import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import { runIntake } from '../../src/intake/run.ts';
import type { IntakeResult } from '../../src/intake/run.ts';

const FIXTURES = new URL('../fixtures/reporters/', import.meta.url);
const OPTIONS = { timeoutMs: 60_000, maxOutputBytes: 5_000_000 };
const dirs: string[] = [];

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'winshift-run-'));
  dirs.push(dir);
  return dir;
}

async function project(testScript: string, files: Record<string, string> = {}): Promise<string> {
  const dir = await tempDir();
  await writeFile(join(dir, 'package.json'), JSON.stringify({ type: 'module', scripts: { test: testScript } }));
  for (const [name, text] of Object.entries(files)) {
    await mkdir(join(dir, name, '..'), { recursive: true });
    await writeFile(join(dir, name), text);
  }
  return dir;
}

/** A fake runner package whose bin is `source`, so no install and no network are needed. */
async function fakeRunner(dir: string, name: string, source: string): Promise<void> {
  const pkg = join(dir, 'node_modules', name);
  await mkdir(pkg, { recursive: true });
  await writeFile(join(pkg, 'package.json'), JSON.stringify({ name, bin: { [name]: 'cli.js' } }));
  await writeFile(join(pkg, 'cli.js'), source);
}

function completed(result: IntakeResult): Extract<IntakeResult, { status: 'completed' }> {
  assert.equal(result.status, 'completed', JSON.stringify(result));
  return result as Extract<IntakeResult, { status: 'completed' }>;
}

after(async () => {
  for (const dir of dirs) await rm(dir, { recursive: true, force: true });
});

describe('runIntake end to end with node --test', () => {
  const TEST_FILE = [
    "import test from 'node:test';",
    "import assert from 'node:assert/strict';",
    "import path from 'node:path';",
    "test('passes', () => { assert.equal(1, 1); });",
    "test('joins paths', () => { assert.equal(path.join('a', 'b'), 'a/b'); });",
  ].join('\n');

  test('one passing test, and a path.join test that only fails on Windows', async () => {
    const dir = await project('node --test', { 'path.test.js': TEST_FILE });
    const run = join(dir, 'run');
    const result = completed(await runIntake(dir, run, OPTIONS));
    assert.equal(result.runner, 'node-test');
    assert.equal(result.packageManager, 'npm');
    assert.equal(result.totals.total, 2);
    if (process.platform === 'win32') {
      assert.equal(result.totals.failed, 1);
      assert.equal(result.totals.passed, 1);
      assert.equal(result.failures.length, 1);
      const [failure] = result.failures;
      assert.equal(failure.file, 'path.test.js');
      assert.equal(failure.title, 'joins paths');
      assert.equal(failure.classification.cls, 'PATH_SEPARATOR');
      assert.equal(result.exitCode, 1);
    } else {
      assert.equal(result.totals.failed, 0);
      assert.equal(result.totals.passed, 2);
      assert.deepEqual(result.failures, []);
      assert.equal(result.exitCode, 0);
    }
    assert.ok(result.evidence.reportPath);
    const raw = await readFile(result.evidence.reportPath, 'utf8');
    assert.ok(raw.startsWith('TAP version 13'));
    assert.equal(await readFile(result.evidence.stdoutPath, 'utf8'), raw);
    await readFile(result.evidence.stderrPath, 'utf8');
  });
});

describe('runIntake with fake runner packages', () => {
  test('Vitest JSON: the real fixture comes back with its exact totals and classes', async () => {
    const dir = await project('vitest run');
    await copyFile(new URL('vitest-json-schema.json', FIXTURES), join(dir, 'fixture.json'));
    const source = [
      "import { copyFileSync } from 'node:fs';",
      "const out = process.argv.find((arg) => arg.startsWith('--outputFile=')).slice('--outputFile='.length);",
      "copyFileSync(new URL('../../fixture.json', import.meta.url), out);",
      'process.exit(1);',
    ].join('\n');
    await fakeRunner(dir, 'vitest', source);
    const result = completed(await runIntake(dir, join(dir, 'run'), OPTIONS));
    assert.equal(result.runner, 'vitest');
    assert.deepEqual([result.totals.total, result.totals.passed, result.totals.failed, result.totals.skipped], [13_616, 13_561, 31, 24]);
    assert.equal(result.failures.length, 31);
    assert.ok(result.failures.some((failure) => failure.classification.cls === 'PATH_SEPARATOR'));
    assert.equal(result.evidence.reportPath, join(dir, 'run', 'reporter.json'));
  });

  test('Mocha JSON: the real fixture comes back with its exact totals and classes', async () => {
    const dir = await project('mocha');
    await copyFile(new URL('mocha-sample.json', FIXTURES), join(dir, 'fixture.json'));
    const source = [
      "import { copyFileSync } from 'node:fs';",
      "const out = process.argv.find((arg) => arg.startsWith('output=')).slice('output='.length);",
      "copyFileSync(new URL('../../fixture.json', import.meta.url), out);",
      'process.exit(2);',
    ].join('\n');
    await fakeRunner(dir, 'mocha', source);
    const result = completed(await runIntake(dir, join(dir, 'run'), OPTIONS));
    assert.equal(result.runner, 'mocha');
    assert.deepEqual([result.totals.total, result.totals.passed, result.totals.failed, result.totals.skipped], [3, 1, 2, 0]);
    assert.deepEqual(result.failures.map((failure) => failure.classification.cls), ['PATH_SEPARATOR', 'LINE_ENDINGS']);
    assert.equal(result.evidence.reportPath, join(dir, 'run', 'reporter.json'));
  });

  test('AVA TAP: the real fixture comes back as five failures', async () => {
    const dir = await project('xo && ava');
    await copyFile(new URL('ava-trash-cli.tap', FIXTURES), join(dir, 'fixture.tap'));
    const source = "import { readFileSync } from 'node:fs'; process.stdout.write(readFileSync(new URL('../../fixture.tap', import.meta.url))); process.exit(1);";
    await fakeRunner(dir, 'ava', source);
    const result = completed(await runIntake(dir, join(dir, 'run'), OPTIONS));
    assert.deepEqual([result.totals.total, result.totals.passed, result.totals.failed], [5, 0, 5]);
    assert.equal(result.failures.length, 5);
  });

  test('a runner that dies without a report is a crashed result with its stderr', async () => {
    const dir = await project('jest');
    await fakeRunner(dir, 'jest', "console.error('config is broken'); process.exit(2);");
    const result = await runIntake(dir, join(dir, 'run'), OPTIONS);
    assert.ok(result.status === 'crashed' && result.reason === 'no-report', JSON.stringify(result));
    assert.match(result.detail, /config is broken/);
    assert.equal(result.exitCode, 2);
  });

  test('garbage in the report file is an unparseable-report result', async () => {
    const dir = await project('jest');
    await fakeRunner(dir, 'jest', "import { writeFileSync } from 'node:fs'; writeFileSync(process.argv.find((a) => a.startsWith('--outputFile=')).slice(13), 'not json');");
    const result = await runIntake(dir, join(dir, 'run'), OPTIONS);
    assert.ok(result.status === 'crashed' && result.reason === 'unparseable-report', JSON.stringify(result));
  });

  test('a non-zero exit with a clean report is exited-without-failures', async () => {
    const dir = await project('ava');
    await fakeRunner(dir, 'ava', "console.log('TAP version 13\\nok 1 - fine\\n1..1\\n# tests 1\\n# pass 1\\n# fail 0'); process.exit(1);");
    const result = await runIntake(dir, join(dir, 'run'), OPTIONS);
    assert.ok(result.status === 'crashed' && result.reason === 'exited-without-failures', JSON.stringify(result));
  });

  test('a hung runner is a timeout result with evidence paths', async () => {
    const dir = await project('ava');
    await fakeRunner(dir, 'ava', 'setTimeout(() => {}, 60000);');
    const result = await runIntake(dir, join(dir, 'run'), { timeoutMs: 500, maxOutputBytes: 1000 });
    assert.equal(result.status, 'timeout');
    assert.ok(result.status === 'timeout' && result.evidence.stderrPath.endsWith('stderr.txt'));
  });

  test('a runner that floods its output is an output-too-large result', async () => {
    const dir = await project('ava');
    await fakeRunner(dir, 'ava', "process.stdout.write('x'.repeat(200000)); setTimeout(() => {}, 60000);");
    const result = await runIntake(dir, join(dir, 'run'), { timeoutMs: 30_000, maxOutputBytes: 1000 });
    assert.equal(result.status, 'output-too-large');
  });

  test('a JSON report over the size limit is unparseable, not read into memory', async () => {
    const dir = await project('jest');
    await fakeRunner(dir, 'jest', "import { writeFileSync } from 'node:fs'; writeFileSync(process.argv.find((a) => a.startsWith('--outputFile=')).slice(13), JSON.stringify({ testResults: [], pad: 'x'.repeat(5000) }));");
    const result = await runIntake(dir, join(dir, 'run'), { timeoutMs: 30_000, maxOutputBytes: 2000 });
    assert.ok(result.status === 'crashed' && result.reason === 'unparseable-report', JSON.stringify(result));
  });
});

describe('runIntake without a runnable project', () => {
  test('typed unsupported results', async () => {
    const empty = await tempDir();
    assert.deepEqual(await runIntake(empty, join(empty, 'run'), OPTIONS), {
      status: 'unsupported',
      reason: 'no-package-json',
      detail: `no package.json in ${empty}`,
    });
    const notInstalled = await project('vitest run');
    const result = await runIntake(notInstalled, join(notInstalled, 'run'), OPTIONS);
    assert.ok(result.status === 'unsupported' && result.reason === 'runner-not-installed');
    const mocha = await project('mocha');
    const mochaResult = await runIntake(mocha, join(mocha, 'run'), OPTIONS);
    assert.ok(mochaResult.status === 'unsupported' && mochaResult.reason === 'runner-not-installed');
  });

  test('invalid arguments throw a clear TypeError', async () => {
    await assert.rejects(runIntake('', 'run', OPTIONS), /projectDir/);
    await assert.rejects(runIntake('.', 5 as never, OPTIONS), /runDir/);
    await assert.rejects(runIntake('.', 'run', { timeoutMs: 0, maxOutputBytes: 1 }), /timeoutMs/);
  });
});
