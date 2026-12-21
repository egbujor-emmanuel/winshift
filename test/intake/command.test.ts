import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildCommand, resolveRunnerBin, validateOptions } from '../../src/intake/command.ts';
import type { RunnerCommand } from '../../src/intake/command.ts';
import type { RunnerKind } from '../../src/intake/types.ts';

const OPTIONS = { timeoutMs: 60_000, maxOutputBytes: 1_000_000 };
const dirs: string[] = [];

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'winshift-command-'));
  dirs.push(dir);
  return dir;
}

async function installRunner(projectDir: string, name: string, bin: unknown, binFile = 'cli.js'): Promise<void> {
  const dir = join(projectDir, 'node_modules', name);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'package.json'), JSON.stringify({ name, bin }));
  await writeFile(join(dir, binFile), '');
}

function ok(result: Awaited<ReturnType<typeof buildCommand>>): RunnerCommand {
  assert.ok(result.ok, result.ok ? '' : result.detail);
  return result.command;
}

after(async () => {
  for (const dir of dirs) await rm(dir, { recursive: true, force: true });
});

describe('buildCommand', () => {
  test('vitest: the evidence reporter by file URL, then the JSON reporter and its file under the run directory', async () => {
    const project = await tempDir();
    await installRunner(project, 'vitest', { vitest: 'vitest.mjs' }, 'vitest.mjs');
    const run = join(project, 'run');
    const command = ok(await buildCommand({ runner: 'vitest', testPaths: [] }, project, run, OPTIONS));
    const outputFile = resolve(run, 'reporter.json');
    assert.equal(command.file, process.execPath);
    const reporterUrl = pathToFileURL(resolve(import.meta.dirname, '..', '..', 'src', 'intake', 'reporters', 'vitest-evidence.mjs')).href;
    assert.deepEqual(command.args, [join(project, 'node_modules', 'vitest', 'vitest.mjs'), 'run', `--reporter=${reporterUrl}`, '--reporter=json', `--outputFile=${outputFile}`]);
    assert.ok(reporterUrl.startsWith('file:///'));
    assert.ok(existsSync(fileURLToPath(reporterUrl)));
    const evidencePath = resolve(run, 'vitest-evidence.json');
    assert.deepEqual(command.env, { WINSHIFT_VITEST_OUT: evidencePath });
    assert.deepEqual(command.evidence, { format: 'vitest-evidence', path: evidencePath });
    assert.deepEqual(command.report, { kind: 'file', format: 'json', path: outputFile });
    assert.equal(command.cwd, resolve(project));
    assert.deepEqual([command.timeoutMs, command.maxOutputBytes], [60_000, 1_000_000]);
  });

  test('jest: --json --outputFile, bin given as a string', async () => {
    const project = await tempDir();
    await installRunner(project, 'jest', 'bin/jest.js', join('jest.js'));
    await mkdir(join(project, 'node_modules', 'jest', 'bin'), { recursive: true });
    await writeFile(join(project, 'node_modules', 'jest', 'bin', 'jest.js'), '');
    const command = ok(await buildCommand({ runner: 'jest', testPaths: [] }, project, join(project, 'run'), OPTIONS));
    assert.deepEqual(command.args.slice(1, 2), ['--json']);
    assert.equal(command.evidence, undefined);
    assert.equal(command.env, undefined);
    assert.ok(command.args[2].startsWith('--outputFile='));
    assert.equal(command.report.kind, 'file');
  });

  test('ava: --tap on stdout', async () => {
    const project = await tempDir();
    await installRunner(project, 'ava', { ava: 'cli.js', other: 'x.js' });
    const command = ok(await buildCommand({ runner: 'ava', testPaths: [] }, project, join(project, 'run'), OPTIONS));
    assert.equal(command.args[1], '--tap');
    assert.deepEqual(command.report, { kind: 'stdout', format: 'tap' });
  });

  test('node --test needs no install and keeps the script paths', async () => {
    const project = await tempDir();
    const command = ok(await buildCommand({ runner: 'node-test', testPaths: ['test/a.test.js'] }, project, join(project, 'run'), OPTIONS));
    assert.deepEqual(command.args, ['--test', '--test-reporter=tap', 'test/a.test.js']);
    assert.equal(command.file, process.execPath);
  });

  test('never a shell, a .cmd shim or npx', async () => {
    const project = await tempDir();
    await installRunner(project, 'ava', 'cli.js');
    const command = ok(await buildCommand({ runner: 'ava', testPaths: [] }, project, join(project, 'run'), OPTIONS));
    for (const text of [command.file, ...command.args]) assert.ok(!/\.cmd$|npx|cmd\.exe/i.test(text), text);
  });

  test('mocha: --reporter json with --reporter-option output=<file>, resolved through its bin', async () => {
    const project = await tempDir();
    await installRunner(project, 'mocha', { mocha: './bin/mocha.js', _mocha: './bin/_mocha' }, 'unused.js');
    await mkdir(join(project, 'node_modules', 'mocha', 'bin'), { recursive: true });
    await writeFile(join(project, 'node_modules', 'mocha', 'bin', 'mocha.js'), '');
    const run = join(project, 'run');
    const command = ok(await buildCommand({ runner: 'mocha', testPaths: [] }, project, run, OPTIONS));
    const outputFile = resolve(run, 'reporter.json');
    assert.equal(command.file, process.execPath);
    assert.deepEqual(command.args, [join(project, 'node_modules', 'mocha', 'bin', 'mocha.js'), '--reporter', 'json', '--reporter-option', `output=${outputFile}`]);
    assert.deepEqual(command.report, { kind: 'file', format: 'json', path: outputFile });
  });

  test('mocha: a comma in the run directory is refused, Mocha would cut the option there', async () => {
    const project = await tempDir();
    await installRunner(project, 'mocha', { mocha: 'cli.js' });
    const result = await buildCommand({ runner: 'mocha', testPaths: [] }, project, join(project, 'a,b'), OPTIONS);
    assert.ok(!result.ok && result.reason === 'runner-not-supported' && result.detail.includes('comma'));
  });

  test('typed failures: not installed, no bin, bin outside the package, bin missing', async () => {
    const project = await tempDir();
    const run = join(project, 'run');
    const detail = async (runner: RunnerKind): Promise<string> => {
      const result = await buildCommand({ runner, testPaths: [] }, project, run, OPTIONS);
      assert.ok(!result.ok);
      return result.reason;
    };
    assert.equal(await detail('jest'), 'runner-not-installed');
    await installRunner(project, 'jest', undefined);
    assert.equal(await detail('jest'), 'invalid-runner-package');
    await installRunner(project, 'vitest', '../../evil.js');
    assert.equal(await detail('vitest'), 'invalid-runner-package');
    await installRunner(project, 'ava', 'missing.js');
    assert.equal(await detail('ava'), 'invalid-runner-package');
    assert.equal(await detail('mocha'), 'runner-not-installed');
  });

  test('finds the runner in a parent node_modules (monorepo hoisting)', async () => {
    const root = await tempDir();
    await installRunner(root, 'ava', 'cli.js');
    const child = join(root, 'packages', 'a');
    await mkdir(child, { recursive: true });
    const bin = await resolveRunnerBin(child, 'ava');
    assert.ok(bin.ok);
  });

  test('rejects invalid options', async () => {
    assert.throws(() => validateOptions({ timeoutMs: 0, maxOutputBytes: 10 }), /timeoutMs/);
    assert.throws(() => validateOptions({ timeoutMs: 10, maxOutputBytes: 1.5 }), /maxOutputBytes/);
    assert.throws(() => validateOptions(undefined as never), /timeoutMs/);
    await assert.rejects(buildCommand({ runner: 'ava', testPaths: [] }, '.', '.', { timeoutMs: -1, maxOutputBytes: 1 }), TypeError);
  });
});
