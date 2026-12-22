import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { ClassifiedFailure } from '../../src/intake/run.ts';
import { MAX_CLUSTER_TESTS, splitParts } from '../../src/diagnose/split.ts';

function make(file: string, title: string): ClassifiedFailure {
  return { file, title, message: 'm', classification: { cls: 'FILE_LOCK', rule: 't', evidence: 'EBUSY' } };
}

describe('splitParts', () => {
  test('a cluster within the cap stays whole, knock-ons included', () => {
    const parts = splitParts([make('a', '1'), make('b', '2')], [make('z', 'k')]);
    assert.equal(parts.length, 1);
    assert.deepEqual(parts[0]?.knockOn.map((f) => f.title), ['k']);
  });

  test('files stay whole and parts hold at most the cap', () => {
    const failures = [...Array.from({ length: 10 }, (_, i) => make('a', `a${i}`)), ...Array.from({ length: 10 }, (_, i) => make('b', `b${i}`))];
    const parts = splitParts(failures, [make('b', 'after'), make('nowhere', 'lost'), make('', 'nameless')]);
    assert.deepEqual(parts.map((p) => p.failures.length), [10, 10]);
    assert.deepEqual(parts.map((p) => p.knockOn.map((f) => f.title)), [['lost', 'nameless'], ['after']]);
  });

  test('one file bigger than the cap is cut', () => {
    const failures = Array.from({ length: MAX_CLUSTER_TESTS + 5 }, (_, i) => make('big', `t${i}`));
    assert.deepEqual(splitParts(failures, []).map((p) => p.failures.length), [MAX_CLUSTER_TESTS, 5]);
  });

  test('no failures give one empty part', () => {
    assert.deepEqual(splitParts([], []), [{ failures: [], knockOn: [] }]);
  });
});
