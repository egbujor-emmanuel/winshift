import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { Cluster } from '../../src/diagnose/cluster.ts';
import { bound, buildFeedbackPrompt, buildFixPrompt, buildHandoffPrompt } from '../../src/fix/prompt.ts';
import type { ClassifiedFailure } from '../../src/intake/run.ts';

function failure(i: number, extra: Partial<ClassifiedFailure> = {}): ClassifiedFailure {
  return { file: `src/a${i}.test.js`, title: `test ${i}`, message: `boom ${i}`, expected: 'a/b', actual: 'a\\b', diff: '- a/b\n+ a\\b', classification: { cls: 'PATH_SEPARATOR', rule: 'r', evidence: 'a\\b' }, ...extra };
}

function cluster(count: number, knockOn: ClassifiedFailure[] = []): Cluster {
  const failures = Array.from({ length: count }, (_, i) => failure(i));
  return { id: 'c-abc', cls: 'PATH_SEPARATOR', evidence: 'a\\b', failures, knockOn, files: failures.map((f) => f.file) };
}

describe('buildFixPrompt', () => {
  test('states the class, each failing test, and the rules', () => {
    const prompt = buildFixPrompt(cluster(2));
    assert.match(prompt, /class PATH_SEPARATOR/);
    assert.match(prompt, /Test 1: test 0/);
    assert.match(prompt, /File: src\/a1\.test\.js/);
    assert.match(prompt, /Expected:/);
    assert.match(prompt, /Actual:/);
    assert.match(prompt, /Diff:/);
    assert.match(prompt, /in the source code, not in the tests/);
    assert.match(prompt, /Never skip, delete, `\.only`/);
    assert.match(prompt, /Never weaken an assertion/);
    assert.match(prompt, /Never add or raise a timeout/);
    assert.match(prompt, /Never add or change a test runner config file/);
    assert.match(prompt, /node:path/);
  });

  test('excerpts are bounded and surplus tests are counted, not listed', () => {
    const big = cluster(20);
    big.failures[0] = failure(0, { message: 'x'.repeat(10_000), stack: 'y'.repeat(10_000) });
    const prompt = buildFixPrompt(big, { maxTests: 3, maxFieldChars: 100 });
    assert.ok(prompt.length < 6000, String(prompt.length));
    assert.match(prompt, /more characters cut/);
    assert.match(prompt, /17 more failing tests/);
    assert.doesNotMatch(prompt, /Test 4:/);
  });

  test('knock-on tests are listed and an absent expected/actual leaves no empty block', () => {
    const prompt = buildFixPrompt({ ...cluster(1), knockOn: [failure(9, { title: 'later' })] });
    assert.match(prompt, /Knock-on failures \(1\)/);
    assert.match(prompt, /src\/a9\.test\.js: later/);
    const bare = buildFixPrompt({ ...cluster(1), failures: [failure(0, { expected: undefined, actual: undefined, diff: undefined })] });
    assert.doesNotMatch(bare, /Expected:/);
  });
});

test('feedback and resume prompts keep the rules and carry the findings as data', () => {
  const prompt = buildFeedbackPrompt(2, ['cluster-tests: 1 still fails', 'anti-cheat: new .skip']);
  assert.match(prompt, /round 2/);
  assert.match(prompt, /Finding 2/);
  assert.match(prompt, /new \.skip/);
  assert.match(prompt, /Never weaken an assertion/);
  const handoff = buildHandoffPrompt('ORIGINAL PROMPT', ' src/a.ts | 2 +-\n 1 file changed');
  assert.ok(handoff.startsWith('ORIGINAL PROMPT'));
  assert.match(handoff, /cut off/);
  assert.match(handoff, /src\/a\.ts \| 2/);
  assert.match(buildHandoffPrompt('P', ''), /\(no changes yet\)/);
});

test('bound leaves short text alone', () => {
  assert.equal(bound('abc', 10), 'abc');
  assert.equal(bound(undefined, 10), '');
  assert.match(bound('abcdef', 3), /^abc\n\[\.\.\. 3 more/);
});
