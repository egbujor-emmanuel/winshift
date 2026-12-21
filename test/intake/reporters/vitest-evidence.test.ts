import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, afterEach, beforeEach, describe, test } from 'node:test';
import Reporter, { stripAnsi } from '../../../src/intake/reporters/vitest-evidence.mjs';

const dirs: string[] = [];
let out = '';
const saved = process.env.WINSHIFT_VITEST_OUT;

beforeEach(async () => {
  const dir = await mkdtemp(join(tmpdir(), 'winshift-evidence-'));
  dirs.push(dir);
  out = join(dir, 'nested', 'evidence.json');
  process.env.WINSHIFT_VITEST_OUT = out;
});

afterEach(() => {
  if (saved === undefined) delete process.env.WINSHIFT_VITEST_OUT;
  else process.env.WINSHIFT_VITEST_OUT = saved;
});

after(async () => {
  for (const dir of dirs) await rm(dir, { recursive: true, force: true });
});

interface Evidence {
  totals: { total: number; passed: number; failed: number; skipped: number };
  failures: Array<{ file: string; fullName: string; errors: Array<Record<string, string>> }>;
  unhandledErrors: Array<Record<string, string>>;
  omittedFailures: number;
  problems: string[];
  reason?: string;
}

function evidence(): Evidence {
  return JSON.parse(readFileSync(out, 'utf8')) as Evidence;
}

function testCase(state: string, fullName: string, errors: unknown[] = [], moduleId = '/p/a.test.js'): unknown {
  return { fullName, module: { moduleId }, result: () => ({ state, errors }) };
}

describe('Vitest 4 API: onTestCaseResult + onTestRunEnd', () => {
  test('counts from the cases and keeps expected, actual, diff and code of each failure', () => {
    const reporter = new Reporter();
    const error = { name: 'AssertionError', message: 'expected [ Array(1) ] to deeply equal [ Array(1) ]', stack: 'at x', expected: '"file:///a"', actual: '"file:///C:/a"', diff: '- a\n+ b', code: 'ERR_X' };
    reporter.onTestCaseResult(testCase('passed', 'ok'));
    reporter.onTestCaseResult(testCase('failed', 'suite > bad', [error]));
    reporter.onTestCaseResult(testCase('skipped', 'later'));
    reporter.onTestCaseResult(testCase('pending', 'todo'));
    reporter.onTestRunEnd([], [{ name: 'Error', message: 'unhandled boom', stack: 's' }], 'failed');
    const data = evidence();
    assert.deepEqual(data.totals, { total: 4, passed: 1, failed: 1, skipped: 2 });
    assert.deepEqual(data.failures, [{ file: '/p/a.test.js', fullName: 'suite > bad', errors: [error] }]);
    assert.deepEqual(data.unhandledErrors, [{ name: 'Error', message: 'unhandled boom', stack: 's' }]);
    assert.equal(data.reason, 'failed');
    assert.deepEqual(data.problems, []);
  });

  test('a module that failed to load becomes a failure', () => {
    const reporter = new Reporter();
    reporter.onTestRunEnd([{ moduleId: '/p/broken.js', errors: () => [new Error('cannot import')] }, { moduleId: '/p/fine.js', errors: () => [] }, {}], [], 'failed');
    const data = evidence();
    assert.equal(data.failures.length, 1);
    assert.equal(data.failures[0].fullName, '(test suite failed to run)');
    assert.equal(data.failures[0].errors[0].message, 'cannot import');
  });

  test('onTestRunStart clears an earlier run', () => {
    const reporter = new Reporter();
    reporter.onTestCaseResult(testCase('failed', 'old', [{ message: 'x' }]));
    reporter.onTestRunStart();
    reporter.onTestRunEnd([], [], 'passed');
    assert.deepEqual(evidence().totals, { total: 0, passed: 0, failed: 0, skipped: 0 });
  });
});

describe('Vitest 1 to 3 API: onFinished', () => {
  const files = [
    {
      type: 'file',
      name: 'a.test.js',
      filepath: '/p/a.test.js',
      result: { state: 'fail' },
      tasks: [
        { type: 'test', name: 'top', result: { state: 'pass' } },
        {
          type: 'suite',
          name: 'outer',
          tasks: [
            { type: 'test', name: 'bad', result: { state: 'fail', errors: [{ message: 'nope', expected: 1, actual: { a: 2 } }] } },
            { type: 'suite', name: 'inner', tasks: [{ type: 'test', name: 'skipped', mode: 'skip', result: { state: 'skip' } }] },
          ],
        },
      ],
    },
    { type: 'file', name: 'b.test.js', filepath: '/p/b.test.js', result: { state: 'fail', errors: [{ message: 'syntax' }] }, tasks: [] },
  ];

  test('walks the task tree; non-string expected and actual are stringified', () => {
    new Reporter().onFinished(files, [{ message: 'late' }]);
    const data = evidence();
    assert.deepEqual(data.totals, { total: 3, passed: 1, failed: 1, skipped: 1 });
    assert.deepEqual(
      data.failures.map((failure) => [failure.file, failure.fullName]),
      [['/p/a.test.js', 'outer > bad'], ['/p/b.test.js', '(test suite failed to run)']],
    );
    assert.equal(data.failures[0].errors[0].expected, '1');
    assert.equal(data.failures[0].errors[0].actual, '{"a":2}');
    assert.equal(data.unhandledErrors[0].message, 'late');
  });

  test('never both APIs for one run: onFinished after onTestCaseResult changes nothing', () => {
    const reporter = new Reporter();
    reporter.onTestCaseResult(testCase('passed', 'one'));
    reporter.onFinished(files, []);
    reporter.onTestRunEnd([], [], 'passed');
    reporter.onFinished(files, []);
    assert.deepEqual(evidence().totals, { total: 1, passed: 1, failed: 0, skipped: 0 });
  });

  test('onTestRunEnd after onFinished does not write a second time', () => {
    const reporter = new Reporter();
    reporter.onFinished(files, []);
    const before = readFileSync(out, 'utf8');
    reporter.onTestRunEnd([], [{ message: 'extra' }], 'failed');
    assert.equal(readFileSync(out, 'utf8'), before);
  });
});

describe('bounds and safety', () => {
  test('strips ANSI and bounds every string', () => {
    const reporter = new Reporter();
    const long = 'x'.repeat(50_000);
    reporter.onTestCaseResult(testCase('failed', 'bad', [{ message: `\u001b[31mred\u001b[0m ${long}`, stack: long }]));
    reporter.onTestRunEnd([], [], 'failed');
    const [error] = evidence().failures[0].errors;
    assert.ok(error.message.startsWith('red xxx'));
    assert.ok(error.message.length < 20_100 && error.stack.length < 20_100);
    assert.match(error.message, /\[truncated \d+ characters\]$/);
    assert.equal(stripAnsi('a\u001b[1;31mb\u001b[0mc\u001b[x\u001b'), 'abc\u001b');
    assert.equal(stripAnsi('c\u001b['), 'c\u001b[');
  });

  test('bounds the total size and the errors kept per test', () => {
    const reporter = new Reporter();
    const big = 'y'.repeat(19_000);
    for (let i = 0; i < 100; i++) reporter.onTestCaseResult(testCase('failed', `t${i}`, Array.from({ length: 9 }, () => ({ message: big, stack: big }))));
    reporter.onTestRunEnd([], [], 'failed');
    const data = evidence();
    assert.equal(data.totals.failed, 100);
    assert.ok(data.omittedFailures > 0 && data.failures.length + data.omittedFailures === 100);
    assert.ok(data.failures.every((failure) => failure.errors.length === 5));
    assert.ok(statSync(out).size < 2_000_000);
  });

  test('a hook that would throw records the problem and the run carries on', () => {
    const reporter = new Reporter();
    reporter.onTestCaseResult(null);
    reporter.onTestCaseResult({ result: () => { throw new Error('result exploded'); } });
    reporter.onTestCaseResult(testCase('passed', 'fine'));
    reporter.onTestRunEnd(null, undefined, undefined);
    const data = evidence();
    assert.equal(data.totals.passed, 1);
    assert.equal(data.problems.length, 2);
    assert.ok(data.problems[1].includes('result exploded'));
  });

  test('hostile error objects: throwing getters, circular values, non-objects', () => {
    const reporter = new Reporter();
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    const hostile = { get message(): string { throw new Error('getter'); }, expected: circular, actual: 5n };
    reporter.onTestCaseResult(testCase('failed', 'bad', [hostile, 'plain string', null]));
    reporter.onTestRunEnd([], [], 'failed');
    const errors = evidence().failures[0].errors;
    assert.equal(errors[0].message, '');
    assert.equal(errors[0].actual, '5');
    assert.equal(errors[1].message, 'plain string');
    assert.equal(errors[2].message, 'null');
  });

  test('an error object with no message gets an empty message', () => {
    const reporter = new Reporter();
    reporter.onTestCaseResult(testCase('failed', 'bad', [{ name: 'Error', code: 'ERR_X' }, { message: null }]));
    reporter.onTestRunEnd([], [{ stack: 's' }], 'failed');
    const data = evidence();
    assert.equal(data.failures[0].errors[0].message, '');
    assert.equal(data.failures[0].errors[0].code, 'ERR_X');
    assert.equal(data.failures[0].errors[1].message, '');
    assert.equal(data.unhandledErrors[0].message, '');
  });

  test('no output variable: nothing is written and nothing throws', () => {
    delete process.env.WINSHIFT_VITEST_OUT;
    const reporter = new Reporter();
    reporter.onTestCaseResult(testCase('passed', 'ok'));
    reporter.onTestRunEnd([], [], 'passed');
    assert.equal(existsSync(out), false);
  });

  test('an unwritable path does not throw', async () => {
    const dir = join(out, '..', 'is-a-directory');
    await mkdir(dir, { recursive: true });
    process.env.WINSHIFT_VITEST_OUT = dir;
    const reporter = new Reporter();
    reporter.onTestRunEnd([], [], 'passed');
    assert.ok(statSync(dir).isDirectory());
  });
});
