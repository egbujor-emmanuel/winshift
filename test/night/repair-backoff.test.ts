/** Every Fixer of the night (first pass and watch rounds alike) backs off on the night's clock and stops at the night's stop time. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Cluster } from '../../src/diagnose/cluster.ts';
import { RETRY_WAITS_MS, waitForRetry } from '../../src/fix/backoff.ts';
import { fixInput } from '../../src/night/repair.ts';
import type { RepairContext } from '../../src/night/repair.ts';

const STOP_AT = Date.parse('2026-12-24T06:00:00Z');

function context(clock: RepairContext['clock']): RepairContext {
  return { repo: 'o/r', repoDir: 'repo', sha: 'a'.repeat(40), worktreesDir: 'worktrees', journalDir: 'journal', env: {}, timeoutSeconds: 60, clock, stopAt: STOP_AT, prepare: async () => undefined } as unknown as RepairContext;
}

test('the Fixer input carries the night clock, stop time and retry waits', () => {
  const clock = { now: () => 1, sleep: async () => undefined };
  const input = fixInput(context(clock), { id: 'c-1' } as Cluster, 100);
  assert.equal(input.backoff?.clock, clock, 'the night clock itself, not a real-clock default');
  assert.equal(input.backoff?.stopAt, STOP_AT);
  assert.equal(input.backoff?.waitsMs, RETRY_WAITS_MS);
  assert.equal(input.attempt, 100);
  assert.equal(input.takeOver, true);
});

test('a rate-limit wait of the Fixer is slept on the night clock, in slices, and never past the stop time', async () => {
  const sleeps: number[] = [];
  let at = STOP_AT - 30 * 60_000;
  const clock = { now: () => at, sleep: async (ms: number) => void (sleeps.push(ms), (at += ms)) };
  const backoff = fixInput(context(clock), { id: 'c-1' } as Cluster, 0).backoff;
  assert.ok(backoff !== undefined);
  assert.equal(await waitForRetry(10 * 60_000, backoff), true);
  assert.equal(sleeps.length, 10, 'ten slices of one minute');
  assert.ok(sleeps.every((ms) => ms <= 60_000));
  assert.equal(await waitForRetry(40 * 60_000, backoff), false, 'a wait past the stop time sleeps nothing');
  assert.equal(sleeps.length, 10);
});
