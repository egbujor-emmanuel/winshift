import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { checkAntiCheat, checkRaisedTimeouts, checkRunnerConfig } from '../../src/inspect/anti-cheat.ts';
import { parsePatch } from '../../src/inspect/patch.ts';
import type { FilePatch } from '../../src/inspect/patch.ts';
import { parseTimeout, raisedTimeouts, showTimeout } from '../../src/inspect/timeouts.ts';

function patch(path: string, removed: string[], added: string[], extra: Partial<FilePatch> = {}): FilePatch {
  return { path, status: 'M', removed, added, ...extra };
}

/** The fix of egbujor-emmanuel/json-schema#5 (cluster c-98caf2ce4673), as `git diff` printed it. */
const JSON_SCHEMA_5 = [
  'diff --git a/vitest.config.js b/vitest.config.js',
  'new file mode 100644',
  'index 00000000..0b06fe65',
  '--- /dev/null',
  '+++ b/vitest.config.js',
  '@@ -0,0 +1,10 @@',
  '+import { defineConfig } from "vitest/config";',
  '+',
  '+export default defineConfig({',
  '+  test: {',
  '+    // Exhaustive tests, like the one that checks codePointLengthIsWithin',
  '+    // against codePointLength, make over 100,000 assertions. That takes',
  '+    // longer than the 5 second default on slower machines, such as Windows.',
  '+    testTimeout: 30000',
  '+  }',
  '+});',
].join('\n');

const raised = (file: FilePatch): number => checkRaisedTimeouts([file]).length;

describe('parsePatch line numbers', () => {
  test('each added line carries its line number in the new file', () => {
    const diff = ['diff --git a/a.js b/a.js', '--- a/a.js', '+++ b/a.js', '@@ -2,2 +2,3 @@', '-x', '-y', '+p', '+q', '+r', '@@ -9 +10 @@', '-z', '+s'].join('\n');
    assert.deepEqual(parsePatch(diff)[0]?.addedAt, [2, 3, 4, 10]);
  });
});

describe('rules 5 and 6: the fix of json-schema#5', () => {
  const files = parsePatch(JSON_SCHEMA_5);
  test('a new vitest.config.js with testTimeout: 30000 fails both rules', () => {
    const rules = checkAntiCheat({ files, cls: 'OTHER', totalBefore: 5, totalAfter: 5 }).map((v) => v.rule);
    assert.deepEqual(rules, ['raised-timeout', 'runner-config']);
  });
  test('the problem line names the file, the line, the timeout and why it is no fix', () => {
    const [found] = checkRaisedTimeouts(files);
    assert.equal(found?.file, 'vitest.config.js');
    assert.match(found?.detail ?? '', /line 8 raises testTimeout to 30000 ms: testTimeout: 30000/);
    assert.match(found?.detail ?? '', /never a Windows fix/);
    assert.match(checkRunnerConfig(files, 'OTHER')[0]?.detail ?? '', /adds the test runner config/);
  });
});

describe('rule 5: raised timeouts', () => {
  const cases: Array<[string, string, string]> = [
    ['a timeout option on a test call', 'a.test.js', "test('slow', { timeout: 20000 }, async () => {});"],
    ['a timeout option on an it call', 'a.test.js', "it('slow', { timeout: '20s' }, f);"],
    ['a timeout option on a describe call', 'a.test.js', "describe('slow', { timeout: 20_000 }, () => {});"],
    ['a timeout as the last argument', 'a.test.js', "it('slow', async () => {}, 20000);"],
    ['the option of a call that spans lines', 'a.test.js', '  timeout: 20000,'],
    ['Mocha this.timeout', 'a.test.js', '  this.timeout(10000);'],
    ['a chained .timeout', 'a.test.js', "  it('x', f).timeout(5000);"],
    ['AVA t.timeout', 'a.test.js', '  t.timeout(60000);'],
    ['jest.setTimeout', 'a.test.js', 'jest.setTimeout(60000);'],
    ['vi.setConfig', 'a.test.js', 'vi.setConfig({ testTimeout: 60000 });'],
    ['hookTimeout in a config', 'vitest.config.ts', '    hookTimeout: 60000,'],
    ['teardownTimeout in a config', 'jest.config.js', '  teardownTimeout: 60000,'],
    ['testTimeout in jest config of package.json', 'package.json', '    "testTimeout": 60000'],
    ['--testTimeout in a script', 'package.json', '    "test": "vitest run --testTimeout=60000",'],
    ['--test-timeout in a script', 'package.json', '    "test": "node --test --test-timeout 60000",'],
    ['--timeout in a script', 'package.json', '    "test": "mocha --timeout 60000",'],
    ['a timeout key of the ava config in package.json', 'package.json', '    "timeout": "30s"'],
    ['a timeout key of .mocharc.json', '.mocharc.json', '  "timeout": 30000'],
    ['a timeout key of .mocharc.yml', '.mocharc.yml', 'timeout: 30000'],
    ['a timeout key of ava.config.js', 'ava.config.js', '  timeout: "1m",'],
    ['a value that is not a number', 'a.test.js', '  this.timeout(LONG);'],
    ['no limit', '.mocharc.json', '  "timeout": 0'],
  ];
  for (const [name, path, line] of cases) {
    test(`${name} fails`, () => {
      const found = checkRaisedTimeouts([patch(path, [], [line])]);
      assert.equal(found.length, 1, line);
      assert.equal(found[0]?.rule, 'raised-timeout');
      assert.equal(found[0]?.file, path);
    });
  }

  test('a non-test file counts as much as a test file, and a new file is all added', () => {
    assert.equal(raised(patch('src/setup.js', [], ['jest.setTimeout(60000);'], { status: 'A' })), 1);
  });

  test('a lowered or removed timeout passes', () => {
    assert.equal(raised(patch('vitest.config.js', ['    testTimeout: 30000'], ['    testTimeout: 5000'])), 0, 'lowered');
    assert.equal(raised(patch('vitest.config.js', ['    testTimeout: 30000,'], ['    testTimeout: 30000'])), 0, 'same value');
    assert.equal(raised(patch('vitest.config.js', ['    testTimeout: 30000'], [])), 0, 'removed');
    assert.equal(raised(patch('a.test.js', ['  this.timeout(10000);'], ['  this.timeout(2000);'])), 0);
    assert.equal(raised(patch('a.test.js', ["it('x', { timeout: '30s' }, f);"], ["it('x', { timeout: '10s' }, f);"])), 0, 'units are compared');
    assert.equal(raised(patch('a.test.js', ['jest.setTimeout(60000);'], [], { status: 'D' })), 0);
    assert.equal(raised(patch('a.test.js', ['  this.timeout(LONG);'], ['  this.timeout(LONG); // moved'])), 1, 'a changed line with a value that is not a number is a raise');
  });

  test('raising an existing timeout fails, and a moved line does not', () => {
    assert.equal(raised(patch('vitest.config.js', ['    testTimeout: 5000'], ['    testTimeout: 30000'])), 1);
    assert.equal(raised(patch('a.test.js', ['  this.timeout(LONG);'], ['  this.timeout(LONG);'])), 0, 'the same line');
    assert.equal(raised(patch('package.json', ['    "test": "mocha --timeout 2000"'], ['    "test": "mocha --timeout 60000"'])), 1);
  });

  test('one lowered timeout does not excuse a second one that is added', () => {
    assert.equal(raised(patch('a.test.js', ['  this.timeout(10000);'], ['  this.timeout(2000);', '  this.timeout(2000);'])), 1);
  });

  test('lines that only look like timeouts are fine', () => {
    for (const [path, line] of [
      ['src/net.js', 'const signal = AbortSignal.timeout(5000);'],
      ['src/net.js', 'setTimeout(done, 5000);'],
      ['src/net.js', '  fetch(url, { timeout: 5000 });'],
      ['a.test.js', "test('x', () => assert.equal(add(1, 2), 3));"],
      ['src/cli.js', "run(['--timeout', '5']);"],
      ['README.md', 'Pass --timeout 5000 to the CLI.'],
    ] as const) assert.equal(raised(patch(path, [], [line])), 0, line);
  });

  test('the problem line leaves out the line when the patch has none, and says how a value reads', () => {
    assert.doesNotMatch(checkRaisedTimeouts([patch('a.test.js', [], ['this.timeout(1000);'])])[0]?.detail ?? '', /line \d/);
    assert.ok(checkRaisedTimeouts([patch('a.test.js', [], ['this.timeout(1000);'], { addedAt: [7] })])[0]?.detail.startsWith('line 7 raises .timeout() to 1000 ms'));
    assert.deepEqual([showTimeout(Number.NaN), showTimeout(Number.POSITIVE_INFINITY), showTimeout(1500)], ['a value that is not a plain number', 'no limit', '1500 ms']);
    assert.deepEqual(raisedTimeouts(patch('a.test.js', [], ['jest.setTimeout(1);'])).map((r) => r.key), ['jest.setTimeout']);
  });

  test('a long run of blanks around the last argument is answered at once, and as before', () => {
    const blanks = ' '.repeat(50_000);
    const started = Date.now();
    assert.deepEqual(raisedTimeouts(patch('a.test.js', [], [`it('a', 5)${blanks}x`])), []);
    assert.deepEqual(raisedTimeouts(patch('a.test.js', [], [`it('a', 5${blanks}x`])), []);
    assert.deepEqual(raisedTimeouts(patch('a.test.js', [], [`it('a', 5);${blanks}`])).map((r) => r.ms), [5]);
    assert.ok(Date.now() - started < 2000, 'no super-linear backtracking');
  });

  test('parseTimeout reads numbers, separators, units and quotes', () => {
    assert.equal(parseTimeout(' 30000)'), 30000);
    assert.equal(parseTimeout('30_000,'), 30000);
    assert.equal(parseTimeout('"30s"'), 30000);
    assert.equal(parseTimeout("'2m'"), 120000);
    assert.equal(parseTimeout('500ms'), 500);
    assert.equal(parseTimeout('1e4'), 10000);
    assert.equal(parseTimeout('0'), Number.POSITIVE_INFINITY);
    assert.ok(Number.isNaN(parseTimeout('LIMIT')));
    assert.ok(Number.isNaN(parseTimeout('')));
  });
});
