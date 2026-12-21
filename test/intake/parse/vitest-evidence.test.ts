import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { classifyFailure } from '../../../src/classify/rules.ts';
import { parseVitestEvidence } from '../../../src/intake/parse/vitest-evidence.ts';
import { ReporterParseError } from '../../../src/intake/types.ts';

const ROOT = 'C:/work/json-schema';
const FIXTURE = fileURLToPath(new URL('../../fixtures/reporters/vitest-evidence-json-schema.json', import.meta.url));

function evidence(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    version: 1,
    totals: { total: 5, passed: 2, failed: 2, skipped: 1 },
    failures: [
      {
        file: 'C:\\work\\json-schema\\src\\lint\\lower.test.js',
        fullName: 'lower > schema',
        errors: [{ name: 'AssertionError', message: 'expected [ Array(1) ] to deeply equal [ Array(1) ]', stack: 'at lower', expected: '"file:///s/a"', actual: '"file:///C:/s/a"', diff: '- a', code: 'ERR_ASSERTION' }],
      },
      {
        file: '/work/x.test.js',
        fullName: 'find-schema',
        errors: [{ name: 'TypeError', message: 'File URL path must be absolute', code: 'ERR_INVALID_FILE_URL_PATH' }],
      },
    ],
    unhandledErrors: [{ name: 'Error', message: 'late failure', stack: 'at late' }],
    ...overrides,
  });
}

describe('parseVitestEvidence', () => {
  const report = parseVitestEvidence(evidence(), ROOT);

  test('totals come from the evidence file', () => {
    assert.deepEqual([report.total, report.passed, report.failed, report.skipped], [5, 2, 2, 1]);
  });

  test('expected and actual come from the reporter; the file is project-relative', () => {
    const [first] = report.failures;
    assert.equal(first.file, 'src/lint/lower.test.js');
    assert.equal(first.title, 'lower > schema');
    assert.equal(first.expected, '"file:///s/a"');
    assert.equal(first.actual, '"file:///C:/s/a"');
    assert.equal(first.stack, 'at lower');
    assert.equal(classifyFailure(first).rule, 'drive-letter-file-url');
  });

  test('the name and the code go into the text the classifier reads', () => {
    const second = report.failures[1];
    assert.equal(second.message, 'TypeError: File URL path must be absolute [code: ERR_INVALID_FILE_URL_PATH]');
    assert.equal(classifyFailure(second).cls, 'DRIVE_LETTER');
    assert.equal(report.failures[0].message, 'AssertionError: expected [ Array(1) ] to deeply equal [ Array(1) ] [code: ERR_ASSERTION]');
  });

  test('unhandled errors are failures without a file', () => {
    assert.equal(report.failures.length, 3);
    assert.deepEqual(report.failures[2], { file: '', title: '(unhandled error)', message: 'Error: late failure', stack: 'at late' });
  });

  test('without structured expected/actual, the message is read for them', () => {
    const text = evidence({ failures: [{ file: 'a.test.js', fullName: 't', errors: [{ message: 'expected 1 to equal 2' }] }], unhandledErrors: [] });
    const [failure] = parseVitestEvidence(text, ROOT).failures;
    assert.deepEqual([failure.expected, failure.actual], ['2', '1']);
  });

  test('a failure with no errors, no name and no message still has a message and a title', () => {
    const text = evidence({ failures: [{ file: 'a.test.js', errors: [] }, { errors: [{}] }], unhandledErrors: undefined });
    const failures = parseVitestEvidence(text, ROOT).failures;
    assert.deepEqual(failures.map((failure) => [failure.file, failure.title, failure.message]), [
      ['a.test.js', '(untitled test)', '(no message)'],
      ['', '(untitled test)', '(no message)'],
    ]);
  });

  test('invalid input is a ReporterParseError', () => {
    const bad = (text: string, pattern: RegExp): void => assert.throws(() => parseVitestEvidence(text, ROOT), (error) => error instanceof ReporterParseError && pattern.test(error.message));
    bad('not json', /Vitest evidence/);
    bad('[]', /top level/);
    bad(JSON.stringify({ totals: {}, failures: [] }), /totals\.total/);
    bad(JSON.stringify({ totals: { total: -1, passed: 0, failed: 0, skipped: 0 }, failures: [] }), /totals\.total/);
    bad(evidence({ failures: [5] }), /failures entry/);
    bad(evidence({ failures: [{ errors: [7] }] }), /error entry/);
    assert.throws(() => parseVitestEvidence(evidence(), ROOT, 10), /over the limit/);
  });
});

describe('real json-schema evidence fixture', { skip: existsSync(FIXTURE) ? false : `${FIXTURE} is not captured yet: run the evidence reporter on the json-schema suite and save its output there` }, () => {
  const load = () => {
    const report = parseVitestEvidence(readFileSync(FIXTURE, 'utf8'), ROOT);
    return { report, classified: report.failures.map((failure) => ({ failure, classification: classifyFailure(failure) })) };
  };

  test('every failed test has a file, a title and a message', () => {
    const { report, classified } = load();
    assert.ok(report.failed > 0);
    for (const { failure } of classified) assert.ok(failure.file !== '' && failure.title !== '' && failure.message !== '', failure.title);
  });

  test('more than the 4 of 31 failures that the JSON report could classify get a class', () => {
    const { classified } = load();
    const classes = classified.filter(({ classification }) => classification.cls !== 'OTHER');
    assert.ok(classes.length > 4, `${classes.length} classified of ${classified.length}`);
  });

  test('the evidence of every classified failure is a substring of what the classifier read', () => {
    const { classified } = load();
    for (const { failure, classification } of classified) {
      if (classification.cls === 'OTHER') continue;
      const read = [failure.message, failure.stack, failure.expected, failure.actual].filter((text) => text !== undefined);
      assert.ok(
        read.some((text) => text.includes(classification.evidence)),
        `${failure.title}: ${classification.rule} evidence ${JSON.stringify(classification.evidence)}`,
      );
    }
  });
});
