/**
 * A full disk must not crash an unattended night. Before a patient's `prepare` step and before a Fixer worktree, the
 * free space of the run folder's drive is read with `fs.statfs`; below `WINSHIFT_MIN_FREE_GB` (default 3) the patient
 * or cluster is deferred with the reason "low disk", and `disk.low` is logged.
 */
import { statfs as nodeStatfs } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { RunLog } from '../log/events.ts';
export const DEFAULT_MIN_FREE_GB = 3;
export const LOW_DISK_REASON = 'low disk';
const GB = 1024 ** 3;
/** The part of `fs.promises.statfs` the guard reads; tests inject it. */
export type StatFs = (path: string) => Promise<{ bavail: number | bigint; bsize: number | bigint }>;
/** The minimum from `WINSHIFT_MIN_FREE_GB`: a non-negative number, or a clear error. */
export function minFreeGb(env: NodeJS.ProcessEnv): number {
  const raw = env.WINSHIFT_MIN_FREE_GB;
  if (raw === undefined || raw.trim() === '') return DEFAULT_MIN_FREE_GB;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0) throw new Error(`WINSHIFT_MIN_FREE_GB must be a number of gigabytes, 0 or more; got "${raw.slice(0, 40)}"`);
  return value;
}
/** Free GB of the drive holding `path` (or its nearest existing parent); `undefined` when it cannot be read. */
export async function freeGb(path: string, statfs: StatFs = nodeStatfs): Promise<number | undefined> {
  let dir = path;
  for (;;) {
    try {
      const stats = await statfs(dir);
      return (Number(stats.bavail) * Number(stats.bsize)) / GB;
    } catch (error) {
      const parent = dirname(dir);
      if (parent === dir || (error as NodeJS.ErrnoException).code !== 'ENOENT') return undefined;
      dir = parent;
    }
  }
}
export interface DiskGuard {
  env: NodeJS.ProcessEnv;
  log: RunLog;
  statfs?: StatFs;
}
/** `undefined` when there is room (or the space cannot be read); else the reason to defer, after logging `disk.low`. */
export async function lowDiskReason(guard: DiskGuard, dir: string, fields: Record<string, unknown>): Promise<string | undefined> {
  const min = minFreeGb(guard.env);
  const free = await freeGb(dir, guard.statfs);
  if (free === undefined || free >= min) return undefined;
  const rounded = Math.round(free * 100) / 100;
  guard.log.event('disk.low', { ...fields, freeGb: rounded, minFreeGb: min, dir });
  return `${LOW_DISK_REASON}: ${rounded} GB free, ${min} GB needed`;
}
