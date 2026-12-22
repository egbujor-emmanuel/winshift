import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { compareCodeUnits } from '../../src/util/compare.ts';
describe('compareCodeUnits', () => {
  test('orders by code unit, not by locale', () => {
    assert.equal(compareCodeUnits('a', 'b'), -1);
    assert.equal(compareCodeUnits('b', 'a'), 1);
    assert.equal(compareCodeUnits('a', 'a'), 0);
    assert.deepEqual(['b', 'B', 'a', 'A'].sort(compareCodeUnits), ['A', 'B', 'a', 'b']);
  });
});
