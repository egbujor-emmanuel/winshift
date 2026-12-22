import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { resetTime, sleepUntil } from '../../src/night/quota.ts';

describe('resetTime', () => {
  test('reads the printed local time', () => {
    assert.equal(resetTime({ line: 'l', resetsAt: '2026-12-21 20:10' }, 0), new Date(2026, 11, 21, 20, 10).getTime());
  });

  test('falls back to the printed wait', () => {
    assert.equal(resetTime({ line: 'l', resetsIn: '1h 6m' }, 1000), 1000 + 66 * 60_000);
    assert.equal(resetTime({ line: 'l', resetsIn: '2d' }, 0), 48 * 3_600_000);
    assert.equal(resetTime({ line: 'l', resetsIn: '45s' }, 0), 45_000);
  });

  test('a 50,000-character near-miss wait is rejected within 100 ms', () => {
    const start = performance.now();
    assert.equal(resetTime({ line: 'l', resetsIn: `1d${' '.repeat(50_000)}x` }, 0), undefined);
    assert.ok(performance.now() - start < 100);
  });

  test('is undefined when nothing parses', () => {
    assert.equal(resetTime({ line: 'l' }, 0), undefined);
    assert.equal(resetTime({ line: 'l', resetsAt: 'soon', resetsIn: 'later' }, 0), undefined);
    assert.equal(resetTime({ line: 'l', resetsIn: '' }, 0), undefined);
  });
});

describe('sleepUntil', () => {
  function clock() {
    const state = { now: 0, sleeps: [] as number[] };
    return { state, now: () => state.now, sleep: async (ms: number) => void (state.sleeps.push(ms), (state.now += ms)) };
  }

  test('sleeps in slices of at most 60 seconds', async () => {
    const c = clock();
    assert.equal(await sleepUntil(150_000, 10_000_000, c), true);
    assert.deepEqual(c.state.sleeps, [60_000, 60_000, 30_000]);
  });

  test('stops at the stop time', async () => {
    const c = clock();
    assert.equal(await sleepUntil(1_000_000, 90_000, c), false);
    assert.deepEqual(c.state.sleeps, [60_000, 30_000]);
  });

  test('does not sleep when the time has come, and reports each slice', async () => {
    const c = clock();
    assert.equal(await sleepUntil(0, 1000, c), true);
    let slices = 0;
    await sleepUntil(120_000, 1_000_000, c, () => (slices += 1));
    assert.equal(slices, 2);
  });
});
