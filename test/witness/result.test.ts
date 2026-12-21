import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { parseWitnessFile } from '../../src/witness/result.ts';

const COMPLETED = { status: 'completed', runner: 'vitest', totals: { total: 2, passed: 1, failed: 1, skipped: 0 }, failures: [{ file: 'a.test.js', title: 't', message: 'm' }] };

function bad(value: unknown, pattern: RegExp): void {
  const parsed = parseWitnessFile(typeof value === 'string' ? value : JSON.stringify(value));
  assert.equal(parsed.ok, false);
  assert.match(parsed.ok ? '' : parsed.detail, pattern);
}

describe('parseWitnessFile', () => {
  test('accepts a completed result and the non-completed statuses', () => {
    assert.deepEqual(parseWitnessFile(JSON.stringify(COMPLETED)), { ok: true, value: COMPLETED });
    for (const status of ['unsupported', 'timeout', 'output-too-large', 'crashed', 'witness-error']) {
      assert.equal(parseWitnessFile(JSON.stringify({ status, detail: 'x' })).ok, true, status);
    }
  });

  test('rejects text that is not JSON, not an object or has an unknown status', () => {
    bad('{nope', /not valid JSON/);
    bad('[]', /no known status/);
    bad('null', /no known status/);
    bad({ status: 'weird' }, /no known status/);
    bad({ status: 5 }, /no known status/);
  });

  test('rejects a completed result with bad totals, runner or failures', () => {
    bad({ ...COMPLETED, totals: undefined }, /totals/);
    bad({ ...COMPLETED, totals: { total: 1, passed: 1, failed: -1, skipped: 0 } }, /totals/);
    bad({ ...COMPLETED, totals: { total: 1.5, passed: 1, failed: 0, skipped: 0 } }, /totals/);
    bad({ ...COMPLETED, runner: 3 }, /runner/);
    bad({ ...COMPLETED, failures: 'x' }, /failures is not an array/);
    bad({ ...COMPLETED, failures: [{ file: 'a', title: 't' }] }, /failures\[0\]/);
    bad({ ...COMPLETED, failures: [null] }, /failures\[0\]/);
  });
});
