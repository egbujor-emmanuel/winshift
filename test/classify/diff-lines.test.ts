import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { parseDiff, separatorInDiffLines } from '../../src/classify/diff-lines.ts';
import { classifyFailure } from '../../src/classify/rules.ts';

// Shapes copied from the evidence fixture: the first two diffs there and findSchema > missing.
const SEPARATOR_DIFF = [
  '- Expected',
  '+ Received',
  '',
  '  [',
  '-   "..\\\\..\\\\folder\\\\a.schema.json#/type",',
  '-   "..\\\\..\\\\folder\\\\b.schema.json#/type",',
  '+   "../../folder/a.schema.json#/type",',
  '+   "../../folder/b.schema.json#/type",',
  '  ]',
].join('\n');

describe('parseDiff', () => {
  test('splits - and + lines, without the legend, per hunk', () => {
    const hunks = parseDiff(`${SEPARATOR_DIFF}\n@@ -9,3 +9,3 @@\n- a\n+ b`);
    assert.equal(hunks.length, 2);
    assert.deepEqual(hunks[0].removed, ['"..\\\\..\\\\folder\\\\a.schema.json#/type",', '"..\\\\..\\\\folder\\\\b.schema.json#/type",']);
    assert.deepEqual(hunks[0].added, ['"../../folder/a.schema.json#/type",', '"../../folder/b.schema.json#/type",']);
    assert.deepEqual(hunks[1], { removed: ['a'], added: ['b'] });
  });

  test('no diff, or a Jest-style Expected/Received diff, has no lines', () => {
    assert.deepEqual(parseDiff(undefined), []);
    assert.deepEqual(parseDiff('Expected: "a"\nReceived: "b"'), [{ removed: [], added: [] }]);
  });

  test('the number of lines read is bounded', () => {
    const hunks = parseDiff('-a\n'.repeat(5000));
    assert.equal(hunks[0].removed.length, 2000);
  });
});

describe('separatorInDiffLines', () => {
  test('a pair that differs only by separator gives the backslash token', () => {
    assert.equal(separatorInDiffLines(parseDiff(SEPARATOR_DIFF)), '..\\\\..\\\\folder\\\\a.schema.json#/type');
  });

  test('lines are paired by position: a shifted pair does not match', () => {
    const diff = '-  a\\b\n-  x\n+  x\n+  a/b';
    assert.equal(separatorInDiffLines(parseDiff(diff)), undefined);
  });

  test('pairs of different content, or with the same separators, do not match', () => {
    assert.equal(separatorInDiffLines(parseDiff('- a\\b\n+ a/c')), undefined);
    assert.equal(separatorInDiffLines(parseDiff('- a\\b\n+ a\\b')), undefined);
    assert.equal(separatorInDiffLines([]), undefined);
  });
});

describe('path-separator-diff-lines rule', () => {
  test('whole values differ, one - and + pair differ only by separator', () => {
    const result = classifyFailure({
      message: 'AssertionError: expected [ Array(2) ] to deeply equal [ Array(2) ]',
      expected: '[\n  "..\\\\..\\\\folder\\\\a.schema.json#/type",\n  "one"\n]',
      actual: '[\n  "../../folder/a.schema.json#/type",\n  "two"\n]',
      diff: '- Expected\n+ Received\n\n  [\n-   "..\\\\..\\\\folder\\\\a.schema.json#/type",\n-   "one"\n+   "../../folder/a.schema.json#/type",\n+   "two"\n  ]',
    });
    assert.deepEqual([result.cls, result.rule, result.evidence], ['PATH_SEPARATOR', 'path-separator-diff-lines', '..\\\\..\\\\folder\\\\a.schema.json#/type']);
  });

  test('without a diff the rule has nothing to read', () => {
    assert.equal(classifyFailure({ message: 'x', expected: 'a\\b one', actual: 'a/b two' }).cls, 'OTHER');
  });
});

describe('drive-letter-file-url-error in actual and + lines', () => {
  const ACTUAL = '{\n  "reason": TypeError {\n    "cause": TypeError {\n      "message": "File URL path must be absolute",\n      "code": "ERR_INVALID_FILE_URL_PATH",\n    },\n  },\n  "status": "unknown",\n}';

  test('the code is only in the nested actual value', () => {
    const result = classifyFailure({ message: "AssertionError: expected { status: 'unknown', …(1) } to match object { status: 'missing', …(1) }", expected: '{ "status": "missing" }', actual: ACTUAL });
    assert.deepEqual([result.cls, result.rule, result.evidence], ['DRIVE_LETTER', 'drive-letter-file-url-error', 'File URL path must be absolute']);
  });

  test('or only on a + diff line', () => {
    const result = classifyFailure({ message: 'x', diff: '- Expected\n+ Received\n\n-   "status": "missing",\n+     "code": "ERR_INVALID_FILE_URL_PATH",' });
    assert.deepEqual([result.rule, result.evidence], ['drive-letter-file-url-error', 'ERR_INVALID_FILE_URL_PATH']);
  });

  test('the same text in expected or on a - line is not a failure of the code under test', () => {
    assert.equal(classifyFailure({ message: 'x', expected: ACTUAL, actual: 'undefined', diff: `-   "code": "ERR_INVALID_FILE_URL_PATH",\n+ undefined` }).cls, 'OTHER');
  });
});
