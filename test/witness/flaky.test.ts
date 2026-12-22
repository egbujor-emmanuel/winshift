import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import { runIntake } from '../../src/intake/run.ts';
import type { ClassifiedFailure } from '../../src/intake/run.ts';
import { confirmFailures } from '../../src/witness/flaky.ts';

const OPTIONS = { timeoutMs: 60_000, maxOutputBytes: 5_000_000 };
const dirs: string[] = [];

after(async () => {
  for (const dir of dirs) await rm(dir, { recursive: true, force: true });
});

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'winshift-flaky-'));
  dirs.push(dir);
  return dir;
}

/** `always.test.js` always fails, `first.test.js` fails on its first run only (the state is a file), `fine.test.js` passes. */
async function project(): Promise<string> {
  const dir = await tempDir();
  await writeFile(join(dir, 'package.json'), JSON.stringify({ type: 'module', scripts: { test: 'node --test' } }));
  await writeFile(join(dir, 'always.test.js'), "import test from 'node:test';\ntest('always fails', () => { throw new Error('boom'); });\n");
  await writeFile(
    join(dir, 'first.test.js'),
    [
      "import test from 'node:test';",
      "import { existsSync, writeFileSync } from 'node:fs';",
      "test('fails once', () => {",
      "  const marker = new URL('./first.marker', import.meta.url);",
      '  if (existsSync(marker)) return;',
      "  writeFileSync(marker, 'seen');",
      "  throw new Error('first run only');",
      '});',
      '',
    ].join('\n'),
  );
  await writeFile(join(dir, 'fine.test.js'), "import test from 'node:test';\ntest('fine', () => {});\n");
  return dir;
}

async function windowsFailures(dir: string): Promise<ClassifiedFailure[]> {
  const result = await runIntake(dir, join(dir, '.run', 'original'), OPTIONS);
  assert.equal(result.status, 'completed', JSON.stringify(result));
  return result.status === 'completed' ? result.failures : [];
}

describe('confirmFailures', () => {
  test('a test that fails in all three runs is deterministic, one that fails only the first time is flaky', async () => {
    const dir = await project();
    const failures = await windowsFailures(dir);
    assert.deepEqual(failures.map((f) => f.title).sort(), ['always fails', 'fails once']);
    const report = await confirmFailures(dir, join(dir, '.run', 'flaky'), failures, OPTIONS);
    assert.deepEqual(report.deterministic.map((f) => f.title), ['always fails']);
    assert.equal(report.flaky.length, 1);
    assert.equal(report.flaky[0]?.failure.title, 'fails once');
    assert.equal(report.flaky[0]?.failedRuns, 1);
    assert.match(report.flaky[0]?.reason ?? '', /passed in rerun 1/);
    assert.equal(report.reruns.length, 2);
    assert.deepEqual(report.reruns[0]?.files.sort(), ['always.test.js', 'first.test.js']);
    assert.deepEqual(report.reruns[1]?.files, ['always.test.js'], 'the second rerun covers only the files still in doubt');
    assert.ok(report.reruns.every((rerun) => rerun.status === 'completed' && rerun.evidence !== undefined));
  });

  test('only the failing files are rerun, so a passing file never runs again', async () => {
    const dir = await project();
    const failures = (await windowsFailures(dir)).filter((f) => f.title === 'always fails');
    const report = await confirmFailures(dir, join(dir, '.run', 'flaky'), failures, OPTIONS);
    assert.deepEqual(report.deterministic.map((f) => f.title), ['always fails']);
    assert.deepEqual(report.reruns.map((r) => r.files), [['always.test.js'], ['always.test.js']]);
  });

  test('a rerun that cannot complete leaves the failures flaky with the reason, and does not throw', async () => {
    const dir = await project();
    const [failure] = await windowsFailures(dir);
    assert.ok(failure);
    await rm(join(dir, 'package.json'));
    const report = await confirmFailures(dir, join(dir, '.run', 'flaky'), [failure], OPTIONS);
    assert.equal(report.deterministic.length, 0);
    assert.match(report.flaky[0]?.reason ?? '', /rerun 1 could not be completed/);
    assert.equal(report.reruns.length, 1);
  });

  test('a failure with no test file is rerun by title over the whole suite; an unusable file name is refused, not run', async () => {
    const dir = await project();
    const failures = await windowsFailures(dir);
    const always = failures.find((f) => f.title === 'always fails');
    const once = failures.find((f) => f.title === 'fails once');
    assert.ok(always && once);
    const report = await confirmFailures(dir, join(dir, '.run', 'flaky'), [{ ...always, file: '' }, { ...once, file: '' }], OPTIONS);
    assert.deepEqual(report.deterministic.map((f) => f.title), ['always fails']);
    assert.equal(report.flaky[0]?.failure.title, 'fails once');
    assert.ok(report.reruns.every((rerun) => rerun.wholeSuite === true && rerun.files.length === 0 && rerun.status === 'completed'));
    const escaping = { ...always, file: '../outside.test.js' };
    const refused = await confirmFailures(dir, join(dir, '.run', 'flaky2'), [escaping], OPTIONS);
    assert.equal(refused.deterministic.length, 0);
    assert.equal(refused.reruns[0]?.status, 'invalid-request');
  });

  test('zero reruns confirm nothing and keep every failure', async () => {
    const dir = await project();
    const failures = await windowsFailures(dir);
    await mkdir(join(dir, '.run'), { recursive: true });
    const report = await confirmFailures(dir, join(dir, '.run', 'flaky'), failures, OPTIONS, 0);
    assert.equal(report.deterministic.length, failures.length);
    assert.deepEqual(report.reruns, []);
  });
});
