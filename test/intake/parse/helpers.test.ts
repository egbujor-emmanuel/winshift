import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { stripAnsi } from '../../../src/intake/parse/ansi.ts';
import { fromAssertionText, fromChaiMessage, fromDiffLines, splitMessageAndStack } from '../../../src/intake/parse/diff-text.ts';
import { normalizeSlashes, relativeToProject, stripLineColumn } from '../../../src/intake/parse/paths.ts';
import { parseYamlBlock, yamlText } from '../../../src/intake/parse/yaml-lite.ts';

describe('stripAnsi', () => {
  test('removes colour and cursor sequences, keeps the text', () => {
    assert.equal(stripAnsi('\u001b[31mred\u001b[0m \u001b[1;32mgreen\u001b[39m'), 'red green');
    assert.equal(stripAnsi('plain'), 'plain');
  });
  test('leaves a lone ESC and an unterminated sequence alone, in linear time', () => {
    assert.equal(stripAnsi('a\u001bb'), 'a\u001bb');
    const hostile = '\u001b['.repeat(100_000);
    const start = performance.now();
    stripAnsi(hostile);
    assert.ok(performance.now() - start < 1000);
  });
});

describe('paths', () => {
  test('normalizeSlashes handles backslashes, file URLs and trailing slashes', () => {
    assert.equal(normalizeSlashes('C:\\a\\b\\'), 'C:/a/b');
    assert.equal(normalizeSlashes('file:///C:/Users/Yoma%20Maroh/a.js'), 'C:/Users/Yoma Maroh/a.js');
    assert.equal(normalizeSlashes('file:///home/me/a.js'), '/home/me/a.js');
    assert.equal(normalizeSlashes('file:///bad%zz'), '/bad%zz');
  });
  test('stripLineColumn removes :line:col and :line only', () => {
    assert.equal(stripLineColumn('C:/a/b.js:5:1'), 'C:/a/b.js');
    assert.equal(stripLineColumn('b.js:12'), 'b.js');
    assert.equal(stripLineColumn('b.js'), 'b.js');
    assert.equal(stripLineColumn('C:/a'), 'C:/a');
  });
  test('relativeToProject: inside, outside, drive-letter case, already relative', () => {
    assert.equal(relativeToProject('C:/work/p/src/a.test.js', 'C:/work/p'), 'src/a.test.js');
    assert.equal(relativeToProject('c:\\Work\\P\\src\\a.test.js', 'C:\\work\\p'), 'src/a.test.js');
    assert.equal(relativeToProject('C:/work/other/a.js', 'C:/work/p'), 'C:/work/other/a.js');
    assert.equal(relativeToProject('/srv/p/a.js', '/srv/p'), 'a.js');
    assert.equal(relativeToProject('/srv/pp/a.js', '/srv/p'), '/srv/pp/a.js');
    assert.equal(relativeToProject('./src/a.js', '/srv/p'), 'src/a.js');
    assert.equal(relativeToProject('/srv/p', '/srv/p'), '');
  });
});

describe('diff-text', () => {
  test('fromChaiMessage', () => {
    assert.deepEqual(fromChaiMessage("AssertionError: expected 'a' to equal 'b'\n    at x"), { actual: "'a'", expected: "'b'" });
    assert.deepEqual(fromChaiMessage('expected 1 to deeply equal 2'), { actual: '1', expected: '2' });
    assert.deepEqual(fromChaiMessage('expected 1 to be 2'), { actual: '1', expected: '2' });
    assert.deepEqual(fromChaiMessage('something else'), {});
    assert.deepEqual(fromChaiMessage('expected something odd'), {});
  });
  test('fromAssertionText prefers the Jest matcher block', () => {
    assert.deepEqual(fromAssertionText('Expected: 1\nReceived: 2'), { expected: '1', actual: '2' });
    assert.deepEqual(fromAssertionText('expected 1 to equal 2'), { actual: '1', expected: '2' });
  });
  test('fromDiffLines', () => {
    assert.deepEqual(fromDiffLines('- a\n+ b\n  same'), { actual: 'a', expected: 'b' });
    assert.deepEqual(fromDiffLines('nothing'), {});
  });
  test('splitMessageAndStack', () => {
    assert.deepEqual(splitMessageAndStack('Error: x\n    at f (a.js:1:1)'), { message: 'Error: x', stack: '    at f (a.js:1:1)' });
    assert.deepEqual(splitMessageAndStack('Error: x'), { message: 'Error: x' });
    assert.deepEqual(splitMessageAndStack('    at only (a.js:1:1)'), { message: '    at only (a.js:1:1)' });
  });
});

describe('yaml-lite', () => {
  test('scalars, quotes, escapes, block scalars and nested maps', () => {
    const map = parseYamlBlock([
      "  name: 'AssertionError'",
      "  path: 'C:\\\\a\\\\b'",
      '  quoted: "tab\\there"',
      "  apostrophe: 'it''s'",
      '  bare: 12.5',
      '  empty:',
      '  block: |-',
      '    line one',
      '',
      '    line two',
      '  folded: >-',
      '    one',
      '    two',
      '  nested:',
      "    'odd key': value",
      '    deeper:',
      '      x: 1',
      '  last: end',
      '  not a pair',
    ]);
    assert.equal(map.name, 'AssertionError');
    assert.equal(map.path, 'C:\\a\\b');
    assert.equal(map.quoted, 'tab\there');
    assert.equal(map.apostrophe, "it's");
    assert.equal(map.bare, '12.5');
    assert.equal(map.empty, '');
    assert.equal(map.block, 'line one\n\nline two');
    assert.equal(map.folded, 'one two');
    assert.deepEqual(map.nested, { 'odd key': 'value', deeper: { x: '1' } });
    assert.equal(map.last, 'end');
    assert.equal(yamlText(map.nested), 'odd key: value\ndeeper: x: 1');
    assert.equal(yamlText(undefined), undefined);
  });
  test('an empty block and an unterminated quoted key give an empty or partial map', () => {
    assert.deepEqual(parseYamlBlock([]), {});
    assert.deepEqual(parseYamlBlock(["'broken: 1"]), {});
  });
});
