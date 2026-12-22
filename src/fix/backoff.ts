/**
 * Rate-limit backoff for the Fixer. A session cut off by the provider's per-minute limit is retried in a FRESH session
 * after a durable wait (10, 10, 20, 20 minutes) through the night's clock, and never past the night's stop time.
 */
import { sleepUntil } from '../night/quota.ts';
import type { SleepClock } from '../night/quota.ts';
import type { Attempt } from './tirion.ts';

const MINUTE_MS = 60_000;

/** Minutes to wait before retry 1, 2, 3 and 4. */
export const RETRY_WAITS_MS: readonly number[] = [10, 10, 20, 20].map((minutes) => minutes * MINUTE_MS);

export interface Backoff {
  clock: SleepClock;
  /** The night's stop time (ms since the epoch). */
  stopAt: number;
  /** The waits before each retry; the number of retries is its length. */
  waitsMs: readonly number[];
}

const RATE_LIMIT_TEXT = /\b429\b|stopped before it answered/i;

function failedRun(attempt: Attempt | undefined): attempt is Extract<Attempt, { kind: 'ran' }> {
  if (attempt?.kind !== 'ran' || attempt.quota !== undefined) return false;
  const classification = attempt.result?.exitClassification;
  return attempt.exitCode !== 0 || attempt.result === undefined || (classification !== undefined && classification !== 'success');
}

/** A run the provider's rate limit cut off: a stream failure, or a failed exit that names the 429. A quota refusal is not one. */
export function isRateLimited(attempt: Attempt | undefined): boolean {
  if (!failedRun(attempt)) return false;
  return attempt.streamFailed || (attempt.exitCode !== 0 && RATE_LIMIT_TEXT.test(attempt.stderrTail));
}

/** The wait before retry `retry` (1-based), or `undefined` when the retries are used up. */
export function waitBefore(retry: number, previous: Attempt | undefined, backoff: Backoff): number | undefined {
  if (retry > backoff.waitsMs.length) return undefined;
  return isRateLimited(previous) ? backoff.waitsMs[retry - 1] : 0;
}

/** Wait `waitMs` through the night's clock. False when the wait would pass the stop time (nothing is slept in that case). */
export async function waitForRetry(waitMs: number, backoff: Backoff): Promise<boolean> {
  if (waitMs === 0) return true;
  const wakeAt = backoff.clock.now() + waitMs;
  if (wakeAt > backoff.stopAt) return false;
  return sleepUntil(wakeAt, backoff.stopAt, backoff.clock);
}

export function defaultBackoff(): Backoff {
  return { clock: { now: Date.now, sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)) }, stopAt: Number.POSITIVE_INFINITY, waitsMs: RETRY_WAITS_MS };
}
