/**
 * Watch round, step 1: retry what was deferred. A cluster that ended `deferred*` (rate limit, quota, low disk) or
 * `needs-human` with a Tirion cut-off as the cause goes through the normal Fixer -> Inspector path again, in a new
 * Fixer epoch of its own (`attempt` = round x 100). `watch-<round>-retry-<cluster>` in the patient's store says a retry
 * finished, so a resumed night never repeats it; the Reporter then opens the draft PR of a newly accepted cluster.
 */
import { writeJsonAtomic } from '../durable/atomic-file.ts';
import type { Cluster } from '../diagnose/cluster.ts';
import { testKey } from '../witness/compare.ts';
import type { Prepared } from './install.ts';
import { oneCluster, recordCluster, repairContext } from './patient-flow.ts';
import type { Recorded } from './patient-flow.ts';
import { completedIntake } from './patient-steps.ts';
import type { PatientCtx, WitnessStepResult } from './patient-steps.ts';
import { readAttempt } from './repair.ts';
import { reportStepBody } from './report-step.ts';

export interface RetryResult {
  retried: string[];
  accepted: string[];
  opened: string[];
}

/** A cluster worth another try: deferred for any reason, or sent to a human only because Tirion was cut off. */
export function isRetryable(outcome: Recorded | undefined): boolean {
  if (outcome === undefined) return false;
  if (outcome.status.startsWith('deferred')) return true;
  return outcome.status === 'needs-human' && (outcome.cutOffSessions?.length ?? 0) > 0;
}

async function newEpoch(ctx: PatientCtx, clusterId: string, round: number): Promise<void> {
  const file = ctx.store.file(`attempt-${clusterId}`);
  if ((await readAttempt(file)) < round * 100) await writeJsonAtomic(file, { attempt: round * 100 });
}

/** Retry the retryable clusters of one patient in `round`. Never throws for one cluster's problem. */
export async function retryDeferred(ctx: PatientCtx, round: number): Promise<RetryResult> {
  const result: RetryResult = { retried: [], accepted: [], opened: [] };
  const found = await ctx.store.read<{ clusters?: Cluster[] }>('clusters');
  const witness = await ctx.store.read<WitnessStepResult | { skipped: string }>('witness');
  const prepared = await ctx.store.read<Prepared>('prepare');
  const intake = await completedIntake(ctx);
  if (found?.clusters === undefined || witness === undefined || 'skipped' in witness || prepared === undefined || typeof intake === 'string') return result;
  const rctx = repairContext(ctx, prepared, intake, witness);
  const wanted = new Set(witness.windowsOnly);
  for (const whole of found.clusters) {
    const marker = `watch-${round}-retry-${whole.id}`;
    const cluster = { ...whole, failures: whole.failures.filter((failure) => wanted.has(testKey(failure))) };
    let outcome = await ctx.store.read<Recorded>(marker);
    if (outcome === undefined) {
      if (cluster.failures.length === 0 || !isRetryable(await ctx.store.read<Recorded>(`cluster-${whole.id}`))) continue;
      ctx.config.phase(`${ctx.patient.upstream} retry ${whole.id}`);
      await newEpoch(ctx, whole.id, round);
      outcome = await oneCluster(ctx, rctx, cluster, false);
      await ctx.store.write(marker, outcome);
      recordCluster(ctx, cluster, outcome);
      ctx.config.log.event('watch.retry', { repo: ctx.patient.upstream, round, clusterId: whole.id, status: outcome.status });
    }
    await ctx.store.write(`cluster-${whole.id}`, outcome);
    result.retried.push(whole.id);
    if (outcome.status === 'accepted') result.accepted.push(whole.id);
  }
  if (result.accepted.length > 0) result.opened = (await reportStepBody(ctx)).opened;
  return result;
}
