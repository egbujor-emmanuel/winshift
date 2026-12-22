import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import { parseWitnessRunArgs, witnessRun } from '../../src/cli/witness-run.ts';
import { parseWitnessFile } from '../../src/witness/result.ts';

const dirs: string[] = [];
after(async () => {
  for (const dir of dirs) await rm(dir, { recursive: true, force: true });
});

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'winshift-wrun-'));
  dirs.push(dir);
  return dir;
}

describe('parseWitnessRunArgs', () => {
  test('takes --project and --out in either order', () => {
    assert.deepEqual(parseWitnessRunArgs(['--project', 'p', '--out', 'o']), { project: 'p', out: 'o' });
    assert.deepEqual(parseWitnessRunArgs(['--out', 'o', '--project', 'p']), { project: 'p', out: 'o' });
  });

  test('--package-dir is optional and validated', () => {
    assert.deepEqual(parseWitnessRunArgs(['--project', 'p', '--package-dir', 'packages/a', '--out', 'o']), { project: 'p', out: 'o', packageDir: 'packages/a' });
    for (const bad of ['..', '/x', '-x']) assert.match(String(parseWitnessRunArgs(['--project', 'p', '--package-dir', bad, '--out', 'o'])), /--package-dir must/, bad);
  });

  test('says what is wrong with anything else', () => {
    assert.match(String(parseWitnessRunArgs([])), /both --project <dir> and --out <file> are required/);
    assert.match(String(parseWitnessRunArgs(['--project', 'p'])), /required/);
    assert.match(String(parseWitnessRunArgs(['--project'])), /--project needs a value/);
    assert.match(String(parseWitnessRunArgs(['--project', '--out', 'o'])), /--project needs a value/);
    assert.match(String(parseWitnessRunArgs(['--project', 'p', '--project', 'q', '--out', 'o'])), /given twice/);
    assert.match(String(parseWitnessRunArgs(['--bogus', 'x'])), /unknown option "--bogus"/);
  });
});

describe('witnessRun', () => {
  test('runs the project tests and writes the intake result as JSON', async () => {
    const project = await tempDir();
    await writeFile(join(project, 'package.json'), JSON.stringify({ type: 'module', scripts: { test: 'node --test' } }));
    await mkdir(join(project, 'test'));
    await writeFile(join(project, 'test', 'a.test.js'), "import test from 'node:test';\nimport assert from 'node:assert/strict';\ntest('ok', () => assert.equal(1, 1));\ntest('bad', () => assert.equal(1, 2));\n");
    const out = join(await tempDir(), 'nested', 'witness.json');
    const result = await witnessRun(['--project', project, '--out', out]);
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /witness-run: completed/);
    const parsed = parseWitnessFile(await readFile(out, 'utf8'));
    assert.ok(parsed.ok);
    if (!parsed.ok || parsed.value.status !== 'completed') return assert.fail('not a completed result');
    assert.equal(parsed.value.totals.failed, 1);
    assert.deepEqual(parsed.value.failures.map((failure) => failure.title), ['bad']);
  });

  test('a project that cannot be tested is a result, not an error', async () => {
    const project = await tempDir();
    const out = join(await tempDir(), 'witness.json');
    const result = await witnessRun(['--project', project, '--out', out]);
    assert.equal(result.code, 0);
    const parsed = parseWitnessFile(await readFile(out, 'utf8'));
    assert.deepEqual(parsed.ok && [parsed.value.status, 'reason' in parsed.value ? parsed.value.reason : ''], ['unsupported', 'no-package-json']);
  });

  test('an output path that cannot be written is exit code 1, not a throw', async () => {
    const project = await tempDir();
    const blocker = join(await tempDir(), 'file');
    await writeFile(blocker, 'x');
    const result = await witnessRun(['--project', project, '--out', join(blocker, 'witness.json')]);
    assert.equal(result.code, 1);
    assert.match(result.stderr, /cannot write/);
  });

  test('bad arguments are exit code 2', async () => {
    const result = await witnessRun(['--project', 'x']);
    assert.equal(result.code, 2);
    assert.match(result.stderr, /winshift witness-run:/);
  });
});
