import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import { classifyFailure } from '../../../src/classify/rules.ts';
import { parseMochaJson } from '../../../src/intake/parse/mocha-json.ts';
import { ReporterParseError } from '../../../src/intake/types.ts';

const FIXTURE = new URL('../../fixtures/reporters/mocha-sample.json', import.meta.url);
const ROOT = 'C:/work/mocha-sample';

describe('Mocha JSON, real Mocha 11.8.2 output from Windows', () => {
  const report = parseMochaJson(readFileSync(FIXTURE, 'utf8'), ROOT);
  const byTitle = (part: string) => {
    const found = report.failures.find((failure) => failure.title.includes(part));
    assert.ok(found, part);
    return found;
  };

  test('exact totals: 3 total, 1 passed, 2 failed', () => {
    assert.deepEqual([report.total, report.passed, report.failed, report.skipped], [3, 1, 2, 0]);
    assert.equal(report.failures.length, 2);
  });

  test('files are project-relative with forward slashes, titles are the full titles', () => {
    for (const failure of report.failures) assert.equal(failure.file, 'test/sample.test.js');
    assert.deepEqual(
      report.failures.map((failure) => failure.title),
      ['paths joins with a forward slash', 'text splits lines on LF'],
    );
  });

  test('message and stack are split, the stack keeps only the frames', () => {
    const failure = byTitle('joins');
    assert.ok(failure.message.startsWith('Expected values to be strictly equal:'));
    assert.ok(failure.stack?.trimStart().startsWith('at Context.<anonymous>'));
    assert.ok(!failure.message.includes('\n    at '));
  });

  test('expected and actual come from err.expected and err.actual', () => {
    const joins = byTitle('joins');
    assert.equal(joins.expected, 'fixtures/a.json');
    assert.equal(joins.actual, 'fixtures\\a.json');
    const split = byTitle('splits');
    assert.equal(split.expected, '[\n  "one"\n  "two"\n]');
    assert.equal(split.actual, '[\n  "one\\r"\n  "two"\n]');
  });

  test('the path.join failure classifies as PATH_SEPARATOR', () => {
    assert.equal(classifyFailure(byTitle('joins')).cls, 'PATH_SEPARATOR');
  });

  test('the EOL split failure classifies as LINE_ENDINGS', () => {
    assert.equal(classifyFailure(byTitle('splits')).cls, 'LINE_ENDINGS');
  });
});

describe('Mocha JSON shape', () => {
  const report = (extra: object): string => JSON.stringify({ failures: [], ...extra });

  test('a hook failure without a file or a message still becomes a record', () => {
    const { failures } = parseMochaJson(report({ failures: [{ title: '"before each" hook', err: {} }] }), '/p');
    assert.deepEqual(failures, [{ file: '', title: '"before each" hook', message: '(no message)' }]);
  });

  test('message falls back to the stack text, ANSI codes are stripped, chai text gives expected and actual', () => {
    const stack = "AssertionError: \u001b[31mexpected 'a' to equal 'b'\u001b[39m\n    at x (/p/t.js:1:1)";
    const { failures } = parseMochaJson(report({ failures: [{ fullTitle: 't', file: '/p/t.js', err: { stack } }] }), '/p');
    assert.equal(failures[0].message, "AssertionError: expected 'a' to equal 'b'");
    assert.equal(failures[0].file, 't.js');
    assert.equal(failures[0].actual, "'a'");
    assert.equal(failures[0].expected, "'b'");
  });

  test('counts fall back to the arrays when stats is missing', () => {
    const result = parseMochaJson(report({ tests: [{}, {}, {}], passes: [{}], pending: [{}] }), '/p');
    assert.deepEqual([result.total, result.passed, result.failed, result.skipped], [3, 1, 0, 1]);
  });

  test('rejects output that is not the Mocha shape', () => {
    assert.throws(() => parseMochaJson('not json', '/p'), ReporterParseError);
    assert.throws(() => parseMochaJson('{"testResults":[]}', '/p'), /failures/);
    assert.throws(() => parseMochaJson('[]', '/p'), /failures/);
    assert.throws(() => parseMochaJson(report({ failures: [1] }), '/p'), /not an object/);
  });

  test('rejects output over the size limit', () => {
    assert.throws(() => parseMochaJson(report({}), '/p', 5), /over the limit/);
  });
});
