/**
 * Retry of transient network failures (a dropped connection must not cost a patient the whole night). A failure whose
 * text names a known network problem is retried after a wait taken from the night's clock (`config.clock.sleep`, so
 * tests stub it), never past the stop time; any other error is thrown at once. Each retry is a `net.retry` event.
 */
import { rm } from 'node:fs/promises';
import { isAbsolute, relative, resolve } from 'node:path';
import { redactProfile } from '../util/redact.ts';
import type { SleepClock } from './quota.ts';
import type { EventSink } from './unlocked-install.ts';

export interface NetRetry {
  clock: SleepClock;
  stopAt: number;
  log: EventSink;
  /** Where the clones live: a partial clone is removed only inside it. */
  patientsDir: string;
}

/** The retry setup of a night: its clock, stop time, log and clone folder. */
export function netOf(config: { clock: SleepClock; stopAt: number; log: EventSink; paths: { patientsDir: string } }): NetRetry {
  return { clock: config.clock, stopAt: config.stopAt, log: config.log, patientsDir: config.paths.patientsDir };
}

export interface RetryPolicy {
  /** The wait before each retry, in seconds; the number of retries is its length. */
  waitsSeconds: readonly number[];
  transient: (text: string) => boolean;
}

const GIT_TRANSIENT = [
  /RPC failed/i,
  /Connection was reset/i,
  /Connection reset/i,
  /Empty reply from server/i,
  /Could not resolve host/i,
  /Failed to connect/i,
  /Connection timed out/i,
  /Operation timed out/i,
  /early EOF/i,
  /unexpected disconnect/i,
  /remote end hung up/i,
  /SSL_read/,
  /gnutls/i,
  /HTTP 5\d\d/,
  /The requested URL returned error: 5\d\d/,
  /timed out after \d+ s/,
];

const INSTALL_TRANSIENT = /ECONNRESET|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|socket hang up|network/i;

export const GIT_POLICY: RetryPolicy = { waitsSeconds: [30, 60, 120, 240], transient: (text) => GIT_TRANSIENT.some((pattern) => pattern.test(text)) };
export const INSTALL_POLICY: RetryPolicy = { waitsSeconds: [60], transient: (text) => INSTALL_TRANSIENT.test(text) };

export interface RetryInfo {
  repo: string;
  /** The git subcommand, or `install`. */
  command: string;
  /** Runs before the wait of each retry (a clone removes its partial directory). */
  cleanup?: () => Promise<void>;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Run `run`; on a transient failure wait and run it again, as often as `policy` allows before the stop time. */
export async function withNetRetry<T>(net: NetRetry | undefined, policy: RetryPolicy, info: RetryInfo, run: () => Promise<T>): Promise<T> {
  if (net === undefined) return run();
  for (let attempt = 1; ; attempt++) {
    try {
      return await run();
    } catch (error) {
      const text = messageOf(error);
      const wait = policy.waitsSeconds[attempt - 1];
      if (wait === undefined || !policy.transient(text) || net.clock.now() + wait * 1000 >= net.stopAt) throw error;
      const stderr = redactProfile(text.split('\n').find((line) => line.trim() !== '') ?? '').slice(0, 300);
      net.log.event('net.retry', { repo: info.repo, command: info.command, attempt, waitSeconds: wait, stderr });
      await info.cleanup?.();
      await net.clock.sleep(wait * 1000);
    }
  }
}

/** Remove `dir`, only when it is inside `parent` (never `parent` itself). */
export async function removeInside(parent: string, dir: string): Promise<void> {
  const rel = relative(resolve(parent), resolve(dir));
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) return;
  await rm(dir, { recursive: true, force: true });
}
