import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import { classifyFailure } from '../../../src/classify/rules.ts';
import { parseTap } from '../../../src/intake/parse/tap.ts';
import { ReporterParseError } from '../../../src/intake/types.ts';

const FIXTURE = new URL('../../fixtures/reporters/ava-trash-cli.tap', import.meta.url);

describe('TAP, real trash-cli output from AVA on Windows', () => {
  const report = parseTap(readFileSync(FIXTURE, 'utf8'), 'C:/work/trash-cli');

  test('exact totals', () => {
    assert.deepEqual([report.total, report.failed, report.passed, report.skipped], [5, 5, 0, 0]);
    assert.equal(report.failures.length, 5);
  });

  test('titles come from the test lines; the file is unknown because AVA TAP has none', () => {
    assert.equal(report.failures[0].title, 'trash file');
    assert.equal(report.failures[4].title, 'verbose mode');
    assert.ok(report.failures.every((failure) => failure.file === ''));
  });

  test('message is composed from name, assertion and details; stack from `at`', () => {
    const [first] = report.failures;
    assert.equal(first.message, 'AssertionError: t.false()\nValue is not `false`:: true');
    assert.ok(first.stack?.includes('ExecutionContext.false (file:///C:/work/trash-cli/node_modules/ava/lib/assert.js:732:15)'));
    assert.equal(first.expected, undefined);
  });

  test('classifies without throwing', () => {
    for (const failure of report.failures) assert.equal(classifyFailure(failure).cls, 'OTHER');
  });
});

// Shape of `node --test --test-reporter=tap` on Node 24, captured on Windows.
const NODE_TAP = String.raw`TAP version 13
# Subtest: passes
ok 1 - passes
  ---
  duration_ms: 2.4545
  type: 'test'
  ...
# Subtest: outer
    # Subtest: inner
        # Subtest: bad one
        not ok 1 - bad one
          ---
          duration_ms: 8.8592
          type: 'test'
          location: 'C:\\work\\proj\\test\\b.test.mjs:3:77'
          failureType: 'testCodeFailure'
          error: |-
            Expected values to be strictly deep-equal:
            + actual - expected
          code: 'ERR_ASSERTION'
          name: 'AssertionError'
          expected:
            a: 'x\\y'
          actual:
            a: 'x/y'
          operator: 'deepStrictEqual'
          stack: |-
            TestContext.<anonymous> (file:///C:/work/proj/test/b.test.mjs:3:106)
            Test.run (node:internal/test_runner/test:1325:25)
          ...
        1..1
    not ok 1 - inner
      ---
      type: 'suite'
      failureType: 'subtestsFailed'
      error: '1 subtest failed'
      ...
    1..1
not ok 2 - outer
  ---
  type: 'suite'
  failureType: 'subtestsFailed'
  ...
# Subtest: skipped
ok 3 - skipped # SKIP
# Subtest: todo
not ok 4 - todo # TODO
# Subtest: throws
not ok 5 - throws
  ---
  location: 'file:///C:/work/proj/test/c.test.mjs:8:1'
  failureType: 'testCodeFailure'
  error: |-
    boom
    line2
  code: 'ERR_TEST_FAILURE'
  ...
1..5
# tests 4
# suites 2
# pass 1
# fail 2
# cancelled 0
# skipped 1
# todo 1
# duration_ms 101.9904
`;

describe('TAP, node --test shape', () => {
  const report = parseTap(NODE_TAP.replaceAll('\n', '\r\n'), 'C:\\work\\proj');

  test('totals come from the reporter summary; parent suites are not failures', () => {
    assert.deepEqual([report.total, report.passed, report.failed, report.skipped], [4, 1, 2, 2]);
    assert.deepEqual(report.failures.map((failure) => failure.title), ['outer > inner > bad one', 'throws']);
  });

  test('location gives a project-relative file; expected and actual are read from the YAML', () => {
    const [bad, throws] = report.failures;
    assert.equal(bad.file, 'test/b.test.mjs');
    assert.equal(bad.expected, 'a: x\\y');
    assert.equal(bad.actual, 'a: x/y');
    assert.equal(bad.message, 'Expected values to be strictly deep-equal:\n+ actual - expected');
    assert.ok(bad.stack?.startsWith('TestContext.<anonymous>'));
    assert.equal(throws.file, 'test/c.test.mjs');
    assert.equal(throws.message, 'boom\nline2');
  });

  test('the nested path failure classifies as PATH_SEPARATOR', () => {
    assert.equal(classifyFailure(report.failures[0]).cls, 'PATH_SEPARATOR');
  });
});

describe('TAP edge cases', () => {
  test('without a summary the test lines are counted', () => {
    const report = parseTap('TAP version 13\nok 1 - a\nnot ok 2 - b\nok 3 - c # SKIP later\n1..3\n', '/p');
    assert.deepEqual([report.total, report.passed, report.failed, report.skipped], [3, 1, 1, 1]);
    assert.equal(report.failures[0].message, 'Test failed: b');
  });

  test('AVA-style difference text gives expected and actual', () => {
    const text = [
      'TAP version 13',
      'not ok 1 - eq',
      '  ---',
      '    name: AssertionError',
      '    assertion: t.is()',
      '    details:',
      "      'Difference (- actual, + expected):': |-",
      '        - a\\b',
      '        + a/b',
      '  ...',
    ].join('\n');
    const [failure] = parseTap(text, '/p').failures;
    assert.equal(failure.actual, 'a\\b');
    assert.equal(failure.expected, 'a/b');
  });

  test('strips ANSI colour codes', () => {
    const [failure] = parseTap('TAP version 13\nnot ok 1 - \u001b[31mred\u001b[39m\n', '/p').failures;
    assert.equal(failure.title, 'red');
  });

  test('rejects text that is not TAP and text over the limit', () => {
    assert.throws(() => parseTap('hello\nworld', '/p'), ReporterParseError);
    assert.throws(() => parseTap('TAP version 13\n', '/p', 5), /over the limit/);
  });
});
