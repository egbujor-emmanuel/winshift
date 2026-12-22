import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { classifyFailure } from '../../src/classify/rules.ts';
import { parseVitestEvidence } from '../../src/intake/parse/vitest-evidence.ts';
import type { ClassifiedFailure, IntakeResult } from '../../src/intake/run.ts';
import { compareRuns } from '../../src/witness/compare.ts';
import type { WitnessFile } from '../../src/witness/result.ts';

const FIXTURE = fileURLToPath(new URL('../fixtures/reporters/vitest-evidence-json-schema.json', import.meta.url));
const EVIDENCE = { stdoutPath: 'o', stderrPath: 'e' };

function windowsRun(): Extract<IntakeResult, { status: 'completed' }> {
  const report = parseVitestEvidence(readFileSync(FIXTURE, 'utf8'), 'C:/work/json-schema');
  const { failures, ...totals } = report;
  const classified: ClassifiedFailure[] = failures.map((failure) => ({ ...failure, classification: classifyFailure(failure) }));
  return { status: 'completed', runner: 'vitest', packageManager: 'npm', exitCode: 1, durationMs: 1, totals, failures: classified, evidence: EVIDENCE };
}

function linuxRun(failures: ClassifiedFailure[], total = 100): WitnessFile {
  return { status: 'completed', runner: 'vitest', packageManager: 'npm', exitCode: failures.length === 0 ? 0 : 1, durationMs: 1, totals: { total, passed: total - failures.length, failed: failures.length, skipped: 0 }, failures, evidence: EVIDENCE };
}

describe('compareRuns on the real json-schema Windows failures', () => {
  const windows = windowsRun();

  test('the fixture holds 30 Windows failures', () => {
    assert.equal(windows.failures.length, 30);
  });

  test('everything that passes on Linux is windows-only', () => {
    const result = compareRuns(windows, linuxRun([]));
    assert.equal(result.status, 'compared');
    if (result.status !== 'compared') return;
    assert.deepEqual(result.counts, { 'windows-only': 30, 'fails-everywhere': 0, 'not-run-on-linux': 0 });
    assert.deepEqual(result.linuxOnly, []);
    assert.equal(result.linuxStatus, 'completed');
  });

  test('a failure on Linux with the same file and title is fails-everywhere; one with another file or title is not', () => {
    const [a, b, c] = windows.failures;
    const sameTitleOtherFile = { ...c, file: `other/${c.file}` };
    const otherTitle = { ...b, title: `${b.title} (renamed)` };
    const linuxOnly = { ...a, file: 'src/only-linux.test.js', title: 'linux only' };
    const result = compareRuns(windows, linuxRun([a, sameTitleOtherFile, otherTitle, linuxOnly]));
    assert.equal(result.status, 'compared');
    if (result.status !== 'compared') return;
    assert.deepEqual(result.counts, { 'windows-only': 29, 'fails-everywhere': 1, 'not-run-on-linux': 0 });
    const labels = new Map(result.failures.map((item) => [`${item.failure.file}|${item.failure.title}`, item.label]));
    assert.equal(labels.get(`${a.file}|${a.title}`), 'fails-everywhere');
    assert.equal(labels.get(`${b.file}|${b.title}`), 'windows-only');
    assert.deepEqual(result.linuxOnly.map((failure) => failure.title).sort(), [linuxOnly.title, sameTitleOtherFile.title, otherTitle.title].sort());
  });

  test('witness-contamination: Linux-only failures in the WinShift checkout are reported apart and never counted as patient failures', () => {
    const [a] = windows.failures;
    const own = (file: string): ClassifiedFailure => ({ ...a, file, title: 'winshift own test' });
    const contaminated = [own('.winshift/test/classify/rules.test.ts'), own('winshift/test/durable/journal.test.ts'), own('.\\winshift\\test\\x.test.ts')];
    const patient = { ...a, file: 'winshift-notes/other.test.js', title: 'patient test' };
    const result = compareRuns(windows, linuxRun([...contaminated, patient]));
    assert.equal(result.status, 'compared');
    if (result.status !== 'compared') return;
    assert.deepEqual(result.contamination, contaminated);
    assert.deepEqual(result.linuxOnly, [patient]);
    assert.deepEqual(result.counts, { 'windows-only': 30, 'fails-everywhere': 0, 'not-run-on-linux': 0 });
  });

  test('when Linux did not complete, or ran no tests, every failure is not-run-on-linux', () => {
    const stopped: WitnessFile[] = [
      { status: 'crashed', runner: 'vitest', reason: 'no-report', detail: 'x', exitCode: 1 },
      { status: 'timeout', runner: 'vitest', timeoutMs: 1, evidence: EVIDENCE },
      { status: 'unsupported', reason: 'no-runner-found', detail: 'x' },
      { status: 'witness-error', detail: 'boom' },
      linuxRun([], 0),
    ];
    for (const linux of stopped) {
      const result = compareRuns(windows, linux);
      assert.equal(result.status, 'compared');
      if (result.status !== 'compared') continue;
      assert.equal(result.counts['not-run-on-linux'], 30, linux.status);
      assert.deepEqual(result.linuxOnly, []);
      assert.deepEqual(result.contamination, []);
    }
  });

  test('a Windows run that did not complete cannot be compared', () => {
    const result = compareRuns({ status: 'timeout', runner: 'vitest', timeoutMs: 1, evidence: EVIDENCE }, linuxRun([]));
    assert.deepEqual(result, { status: 'windows-incomplete', detail: 'the Windows run did not complete (timeout)' });
  });
});
