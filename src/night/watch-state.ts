/**
 * What the watch phase keeps between rounds: the length of a round, the night's own store (`state/watch/<date>/`),
 * the stop checks (the stop time and the `STOP` file in the run folder) and a sleep in slices of at most 60 s that
 * looks at both. A round is written to the store when it starts, so a resumed night continues in the same round.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { createStore } from './store.ts';
import type { Store } from './store.ts';
import type { NightPaths } from './paths.ts';
import { SLICE_MS } from './quota.ts';
import type { SleepClock } from './quota.ts';

/** Run `body` once: a phase that finished before a kill is read back from the store instead. */
export async function onceInRound<T>(store: Store, name: string, body: () => Promise<T>): Promise<T> {
  const stored = await store.read<T>(name);
  if (stored !== undefined) return stored;
  const value = await body();
  await store.write(name, value);
  return value;
}

export const DEFAULT_WATCH_MINUTES = 30;
export const STOP_FILE = 'STOP';

export type StopReason = 'stop-time' | 'stop-file';

/** `WINSHIFT_WATCH_MINUTES` in minutes, from the environment; a missing value is the default, a bad one is an error. */
export function watchMinutes(env: NodeJS.ProcessEnv): number {
  const text = env.WINSHIFT_WATCH_MINUTES;
  if (text === undefined || text.trim() === '') return DEFAULT_WATCH_MINUTES;
  const minutes = Number(text);
  if (!/^\d+(\.\d+)?$/.test(text.trim()) || !Number.isFinite(minutes) || minutes <= 0 || minutes > 24 * 60) {
    throw new Error('WINSHIFT_WATCH_MINUTES must be a number of minutes above 0 and at most 1440');
  }
  return minutes;
}

export function watchStore(paths: NightPaths): Store {
  return createStore(join(paths.stateDir, 'watch', paths.date));
}

export interface RoundRecord {
  startedAt: number;
  nextAt: number;
  done: boolean;
  counts?: Record<string, number>;
}

/** Why the shift must end now, or `undefined`. The stop file is looked at first so a manual stop is reported as one. */
export function stopReason(paths: NightPaths, stopAt: number, clock: SleepClock): StopReason | undefined {
  if (existsSync(join(paths.runDir, STOP_FILE))) return 'stop-file';
  return clock.now() >= stopAt ? 'stop-time' : undefined;
}

/** Sleep until `untilMs` in slices of at most 60 s. Returns the stop reason when the shift must end first. */
export async function sleepWatching(untilMs: number, paths: NightPaths, stopAt: number, clock: SleepClock): Promise<StopReason | undefined> {
  for (;;) {
    const reason = stopReason(paths, stopAt, clock);
    if (reason !== undefined) return reason;
    const now = clock.now();
    if (now >= untilMs) return undefined;
    await clock.sleep(Math.min(SLICE_MS, untilMs - now, stopAt - now));
  }
}
