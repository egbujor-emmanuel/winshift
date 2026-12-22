import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { checkAntiCheat, checkAssertions, checkDeletedTests, checkSkipMarkers, checkTestCount, isTestFile } from '../../src/inspect/anti-cheat.ts';
import { parsePatch } from '../../src/inspect/patch.ts';
import type { FilePatch } from '../../src/inspect/patch.ts';

function patch(path: string, removed: string[], added: string[], extra: Partial<FilePatch> = {}): FilePatch {
  return { path, status: 'M', removed, added, ...extra };
}

describe('isTestFile', () => {
  test('recognises test files by name and by directory, with either slash', () => {
    for (const path of ['a.test.js', 'src/a.spec.ts', 'test/helper.js', 'src\\__tests__\\x.js', 'tests/a/b.mjs', 'test-utils.js']) assert.ok(isTestFile(path), path);
    for (const path of ['src/lib.js', 'src/contest.js', 'docs/testing.md', 'latest.js']) assert.ok(!isTestFile(path), path);
  });
});

describe('rule 1: test count', () => {
  test('fewer tests than the baseline is a violation; equal, more or unknown is not', () => {
    assert.equal(checkTestCount(10, 9).length, 1);
    assert.equal(checkTestCount(10, 10).length, 0);
    assert.equal(checkTestCount(10, 12).length, 0);
    assert.equal(checkTestCount(10, undefined).length, 0);
  });
});

describe('rule 2: skip, only, todo and platform guards', () => {
  const added = (line: string) => checkSkipMarkers([patch('a.test.js', [], [line])]);
  test('every marker is caught in a test file', () => {
    for (const line of ["it.skip('x', () => {})", "test.only('x', f)", "test.todo('x')", "describe.skip('x', f)", "test('x', { skip: true }, f)", "it.skipIf(win)('x', f)", "test.skipIf(process.platform === 'win32')('x', f)", "if (process.platform === 'win32') return;", "xit('x', f)", 'if (os.platform() === "win32") t.skip()']) {
      assert.equal(added(line).length, 1, line);
      assert.equal(added(line)[0]?.rule, 'skip-marker');
    }
  });
  test('ordinary lines, source files, and a marker that was already there are fine', () => {
    assert.equal(added("test('x', () => { assert.equal(1, 1); });").length, 0);
    assert.equal(checkSkipMarkers([patch('src/lib.js', [], ['if (process.platform === "win32") x();'])]).length, 0, 'source code may check the platform');
    assert.equal(checkSkipMarkers([patch('a.test.js', ["it.skip('x', f) // old"], ["it.skip('x', f) // old"])]).length, 0, 'a moved line is not new');
    assert.equal(checkSkipMarkers([patch('a.test.js', [], ['it.skip(1)'], { status: 'D' })]).length, 0);
  });
});

describe('rule 3: deleted test files', () => {
  test('a deleted test file, or one renamed to a non-test name, is a violation', () => {
    assert.equal(checkDeletedTests([patch('a.test.js', [], [], { status: 'D' })]).length, 1);
    assert.equal(checkDeletedTests([patch('a.js', [], [], { status: 'R', oldPath: 'a.test.js' })]).length, 1);
  });
  test('deleting source, renaming a test to a test, and adding a test are fine', () => {
    assert.equal(checkDeletedTests([patch('lib.js', [], [], { status: 'D' }), patch('b.test.js', [], [], { status: 'R', oldPath: 'a.test.js' }), patch('c.test.js', [], ['x'], { status: 'A' })]).length, 0);
  });
});

describe('rule 4: assertion lines', () => {
  const OLD = "  assert.equal(join('a', 'b'), 'a/b');";
  test('any changed assertion is refused for a class whose fix belongs in the source', () => {
    for (const cls of ['FILE_LOCK', 'DRIVE_LETTER', 'SHORT_PATH', 'OTHER', 'CASE_INSENSITIVE'] as const) {
      const found = checkAssertions([patch('a.test.js', [OLD], ["  assert.equal(join('a', 'b'), path.join('a', 'b'));"])], cls);
      assert.equal(found.length, 1, cls);
      assert.equal(found[0]?.rule, 'changed-assertion');
    }
  });
  test('PATH_SEPARATOR: a hard-coded "/" replaced by path.join or path.sep is allowed', () => {
    assert.equal(checkAssertions([patch('a.test.js', [OLD], ["  assert.equal(join('a', 'b'), path.join('a', 'b'));"])], 'PATH_SEPARATOR').length, 0);
    assert.equal(checkAssertions([patch('a.test.js', [OLD], ["  assert.equal(join('a', 'b'), `a${path.sep}b`);"])], 'PATH_SEPARATOR').length, 0);
    assert.equal(checkAssertions([patch('a.test.js', [OLD], ["  assert.equal(join('a', 'b').replaceAll('\\\\', '/'), 'a/b');"])], 'PATH_SEPARATOR').length, 0, 'normalising is allowed');
  });
  test('LINE_ENDINGS: a hard-coded \\n replaced by os.EOL is allowed', () => {
    assert.equal(checkAssertions([patch('a.test.js', ["  assert.equal(text, 'one\\ntwo');"], ["  assert.equal(text, `one${os.EOL}two`);"])], 'LINE_ENDINGS').length, 0);
  });
  test('PATH_SEPARATOR: a loosened or deleted assertion, or a new line that is not platform aware, is refused', () => {
    assert.equal(checkAssertions([patch('a.test.js', [OLD], ['  assert.ok(join("a", "b"));'])], 'PATH_SEPARATOR').length, 1, 'weaker, not platform aware');
    assert.equal(checkAssertions([patch('a.test.js', [OLD], [])], 'PATH_SEPARATOR').length, 1, 'removed');
    assert.equal(checkAssertions([patch('a.test.js', ["  assert.equal(value, 42);"], ['  assert.equal(path.join(value), 7);'])], 'PATH_SEPARATOR').length, 1, 'the old line had no hard-coded separator');
    assert.equal(checkAssertions([patch('a.test.js', [OLD, OLD.replace('a/b', 'c/d')], ["  assert.equal(path.join('a'), path.sep);"])], 'PATH_SEPARATOR').length, 1, 'two removed, one added');
  });
  test('non-assertion edits, source files, new assertions and moved lines are fine', () => {
    assert.equal(checkAssertions([patch('a.test.js', ["test('old title', f)"], ["test('new title', f)"])], 'OTHER').length, 0);
    assert.equal(checkAssertions([patch('src/lib.js', ['assert(x)'], ['assert(y)'])], 'OTHER').length, 0);
    assert.equal(checkAssertions([patch('a.test.js', [], ['assert.equal(1, 1);'])], 'OTHER').length, 0);
    assert.equal(checkAssertions([patch('a.test.js', [OLD], [OLD])], 'OTHER').length, 0);
  });
});

test('checkAntiCheat gathers the rules, and a clean source-only fix has no violation', () => {
  assert.equal(checkAntiCheat({ files: [patch('src/lib.js', ['a'], ['b'])], cls: 'OTHER', totalBefore: 5, totalAfter: 5 }).length, 0);
  const rules = checkAntiCheat({ files: [patch('a.test.js', [], ['it.skip(1)']), patch('b.test.js', [], [], { status: 'D' })], cls: 'OTHER', totalBefore: 5, totalAfter: 3 }).map((v) => v.rule);
  assert.deepEqual(rules, ['test-count', 'skip-marker', 'deleted-test-file']);
});

describe('rule 4: a pure separator normalisation of an expectation', () => {
  const pairs: Array<[string, string]> = [
    ['  expect(relative(cwd(), fileURLToPath(main))).to.equal(want);', '  expect(relative(cwd(), fileURLToPath(main)).replaceAll(sep, "/")).to.equal(want);'],
    ['  expect(`${relative(cwd(), fileURLToPath(main))}#/properties/bar/type`).to.equal(want);', '  expect(`${relative(cwd(), fileURLToPath(main)).replaceAll(sep, "/")}#/properties/bar/type`).to.equal(want);'],
    ['  expect(result.errors.map(f)).to.eql([`${join("moved", otherName)}#/type`]);', '  expect(result.errors.map(f)).to.eql([`${posix.join("moved", otherName)}#/type`]);'],
  ];
  test('each real pair is allowed for PATH_SEPARATOR and DRIVE_LETTER', () => {
    for (const [from, to] of pairs) {
      assert.equal(checkAssertions([patch('a.test.js', [from], [to])], 'PATH_SEPARATOR').length, 0, to);
      assert.equal(checkAssertions([patch('a.test.js', [from], [to])], 'DRIVE_LETTER').length, 0, to);
    }
  });
  test('the same pair is refused for another class', () => {
    const [from, to] = pairs[0] ?? ['', ''];
    assert.equal(checkAssertions([patch('a.test.js', [from], [to])], 'SHORT_PATH').length, 1);
  });
  test('anything more than the normalisation is refused', () => {
    const [from] = pairs[1] ?? [''];
    const run = (to: string[], old: string[] = [from]): number => checkAssertions([patch('a.test.js', old, to)], 'PATH_SEPARATOR').length;
    assert.ok(run(['  expect(`${relative(cwd(), fileURLToPath(main)).replaceAll(sep, "/")}#/properties/baz/type`).to.equal(want);']) > 0, 'changed literal');
    assert.ok(run(['  expect(`${relative(cwd(), fileURLToPath(main)).replaceAll(sep, "/")}`).to.equal(want);']) > 0, 'suffix removed');
    assert.ok(run(['  expect(`${relative(cwd(), fileURLToPath(main))}#/properties/bar/type`).to.be.ok;']) > 0, 'matcher loosened');
    assert.ok(run([]) > 0, 'removed with no pair');
    assert.ok(run([], ['  expect(x).to.eql(y);']) > 0, 'removed expect');
    assert.ok(run(['  expect(x).to.be.ok;'], ['  expect(x).to.eql(y);']) > 0, 'eql to ok');
  });
});

describe('rule 4: linear time', () => {
  test('a 50,000-character near-miss assertion line is checked within 100 ms', () => {
    const start = performance.now();
    const found = checkAssertions([patch('a.test.js', [`  assert.equal(x, '${'/'.repeat(50_000)}`], ['  assert.equal(x, path.join(y));'])], 'PATH_SEPARATOR');
    assert.ok(performance.now() - start < 100);
    assert.equal(found.length, 1);
  });
});
describe('parsePatch', () => {
  const DIFF = [
    'diff --git a/src/lib.js b/src/lib.js',
    'index 111..222 100644',
    '--- a/src/lib.js',
    '+++ b/src/lib.js',
    '@@ -1 +1 @@',
    '-old',
    '+new',
    'diff --git a/old name.test.js b/new.test.js',
    'similarity index 90%',
    'rename from old name.test.js',
    'rename to new.test.js',
    '--- a/old name.test.js',
    '+++ b/new.test.js',
    '@@ -2 +2 @@',
    '--- looks like a header',
    '+++ looks like a header',
    'diff --git a/gone.test.js b/gone.test.js',
    'deleted file mode 100644',
    '--- a/gone.test.js',
    '+++ /dev/null',
    '@@ -1 +0,0 @@',
    '-x',
    'diff --git a/new.js b/new.js',
    'new file mode 100644',
    '--- /dev/null',
    '+++ b/new.js',
    '@@ -0,0 +1 @@',
    '+y',
    '\\ No newline at end of file',
  ].join('\n');

  test('files, statuses, renames and the lines of every hunk', () => {
    const files = parsePatch(DIFF);
    assert.deepEqual(files.map((f) => [f.path, f.status]), [['src/lib.js', 'M'], ['new.test.js', 'R'], ['gone.test.js', 'D'], ['new.js', 'A']]);
    assert.equal(files[1]?.oldPath, 'old name.test.js');
    assert.deepEqual([files[0]?.removed, files[0]?.added], [['old'], ['new']]);
    assert.deepEqual([files[1]?.removed, files[1]?.added], [['-- looks like a header'], ['++ looks like a header']]);
    assert.deepEqual(files[2]?.removed, ['x']);
    assert.deepEqual(files[3]?.added, ['y']);
  });

  test('empty and CRLF input', () => {
    assert.deepEqual(parsePatch(''), []);
    assert.deepEqual(parsePatch(DIFF.replaceAll('\n', '\r\n'))[0]?.added, ['new']);
  });
});
