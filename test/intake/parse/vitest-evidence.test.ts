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
    assert.equal(first.diff, '- a');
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

  const tally = (values: string[]): Record<string, number> => {
    const counts: Record<string, number> = {};
    for (const value of values) counts[value] = (counts[value] ?? 0) + 1;
    return Object.fromEntries(Object.entries(counts).sort(([a], [b]) => a.localeCompare(b)));
  };

  test('exact counts per class and per rule, so a rule change shows up as a diff', () => {
    const { classified } = load();
    assert.equal(classified.length, 30);
    assert.deepEqual(tally(classified.map(({ classification }) => classification.cls)), {
      DRIVE_LETTER: 10,
      OTHER: 5,
      PATH_SEPARATOR: 8,
      SHORT_PATH: 7,
    });
    assert.deepEqual(tally(classified.map(({ classification }) => classification.rule)), {
      'drive-letter-file-url': 9,
      'drive-letter-file-url-error': 1,
      none: 5,
      'path-separator-diff': 6,
      'path-separator-url': 2,
      'short-path-8dot3': 7,
    });
  });

  test('the short-name failures carry the short segment as evidence', () => {
    const { classified } = load();
    const short = classified.filter(({ classification }) => classification.cls === 'SHORT_PATH');
    assert.deepEqual(tally(short.map(({ classification }) => classification.evidence)), { 'USERNA%7E1': 5, 'USERNA~1': 2 });
  });

  test('the file URL error nested in the actual value is a DRIVE_LETTER', () => {
    const { classified } = load();
    const missing = classified.find(({ failure }) => failure.title === 'findSchema > missing > a file that doesn\'t exist');
    assert.ok(missing);
    assert.equal(missing.failure.message.includes('ERR_INVALID_FILE_URL_PATH'), false);
    assert.equal(missing.classification.rule, 'drive-letter-file-url-error');
  });

  test('the failures left as OTHER are knock-ons with no Windows evidence of their own', () => {
    const { classified } = load();
    const other = classified.filter(({ classification }) => classification.cls === 'OTHER').map(({ failure }) => failure.title);
    assert.deepEqual(other, [
      'lint > files > an instance with a syntax error',
      'documentForLint > a reference that finds nothing',
      "documentForLint > a reference that isn't to a schema > what it finds is found, and isn't a schema",
      "documentForLint > a reference that isn't to a schema > one that finds nothing",
      'findSchema > the document being linted > a JSON Pointer into it',
    ]);
  });

  test('the evidence of every classified failure is a substring of what the classifier read', () => {
    const { classified } = load();
    for (const { failure, classification } of classified) {
      if (classification.cls === 'OTHER') continue;
      const read = [failure.message, failure.stack, failure.expected, failure.actual, failure.diff].filter((text) => text !== undefined);
      assert.ok(
        read.some((text) => text.includes(classification.evidence)),
        `${failure.title}: ${classification.rule} evidence ${JSON.stringify(classification.evidence)}`,
      );
    }
  });
});
