/** Quota sleep: when the plan resets, and a sleep in slices of at most 60 s that watches the stop time. */
import type { Quota } from '../fix/result.ts';

export const SLICE_MS = 60_000;
export const RESET_MARGIN_MS = 2 * 60_000;

const LOCAL_TIME = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})$/;
const WAIT = /^(?:(\d+)d\s*)?(?:(\d+)h\s*)?(?:(\d+)m\s*)?(?:(\d+)s)?$/;

/** The reset instant (ms since the epoch), from the printed local time or else the printed wait; `undefined` when neither parses. */
export function resetTime(quota: Quota, nowMs: number): number | undefined {
  const local = quota.resetsAt === undefined ? null : LOCAL_TIME.exec(quota.resetsAt);
  if (local !== null) {
    const [, year, month, day, hour, minute] = local.map(Number);
    const at = new Date(year as number, (month as number) - 1, day as number, hour as number, minute as number).getTime();
    if (Number.isFinite(at)) return at;
  }
  const wait = quota.resetsIn === undefined ? null : WAIT.exec(quota.resetsIn.trim());
  if (wait !== null && wait[0] !== '') {
    const [, days = 0, hours = 0, minutes = 0, seconds = 0] = wait.map((part) => (part === undefined ? 0 : Number(part)));
    return nowMs + (((days as number) * 24 + (hours as number)) * 60 + (minutes as number)) * 60_000 + (seconds as number) * 1000;
  }
  return undefined;
}

export interface SleepClock {
  now: () => number;
  sleep: (ms: number) => Promise<void>;
}

/** Sleep until `untilMs` in slices of at most 60 s. Returns false when `stopMs` came first. */
export async function sleepUntil(untilMs: number, stopMs: number, clock: SleepClock, onSlice?: () => void): Promise<boolean> {
  for (;;) {
    const now = clock.now();
    if (now >= stopMs) return false;
    if (now >= untilMs) return true;
    await clock.sleep(Math.min(SLICE_MS, untilMs - now, stopMs - now));
    onSlice?.();
  }
}
