/**
 * Watch round, step 0: recover a patient whose first pass ended without clusters because a step failed (a dropped
 * network at `prepare`, for one). Its pass runs again through the upstream pass (`runPass`) in the round-scoped store
 * `watch-<round>-recover`; the Windows-only clusters then take the normal Fixer -> Reporter path, like new clusters of an
 * upstream commit. A recovered patient gets a `watch-known` record (so the upstream watch and the PR recheck follow it)
 * and is not recovered again; one that still fails is tried again next round.
 */
import { repairStep } from './patient-flow.ts';
import type { Prepared } from './install.ts';
import type { PatientCtx } from './patient-steps.ts';
import { reportStepBody } from './report-step.ts';
import { runPass } from './upstream-pass.ts';
import { knownClusters, scopeCtx } from './watch-known.ts';

export interface RecoverResult {
  attempted: boolean;
  recovered: boolean;
  /** Draft PRs opened for the recovered clusters. */
  opened: number;
}

const NONE: RecoverResult = { attempted: false, recovered: false, opened: 0 };
const PASS_ORDER = ['prepare', 'intake', 'flaky', 'clusters', 'witness'] as const;

/** True when the first pass has no stored prepare, intake or witness and no earlier round recovered the patient. */
export async function needsRecovery(ctx: PatientCtx): Promise<boolean> {
  if ((await ctx.store.read('watch-known')) !== undefined) return false;
  for (const name of ['prepare', 'intake', 'witness']) {
    if ((await ctx.store.read(name)) === undefined) return true;
  }
  return false;
}

async function failedStep(sub: PatientCtx): Promise<string> {
  for (const name of PASS_ORDER) {
    if ((await sub.store.read(name)) === undefined) return name;
  }
  return 'witness';
}

function stillFailing(ctx: PatientCtx, round: number, step: string, error: string): RecoverResult {
  ctx.config.log.event('watch.patient_still_failing', { repo: ctx.patient.upstream, round, step, error });
  return { attempted: true, recovered: false, opened: 0 };
}

/** Run the recovery of one patient in `round`. Never throws for a failed step. */
export async function recoverPatient(ctx: PatientCtx, round: number): Promise<RecoverResult> {
  if (!(await needsRecovery(ctx))) return NONE;
  const scope = `watch-${round}-recover`;
  const sub = scopeCtx(ctx, scope);
  let found;
  try {
    found = await runPass(sub);
  } catch (error) {
    return stillFailing(ctx, round, await failedStep(sub), error instanceof Error ? error.message : String(error));
  }
  if (typeof found === 'string') return stillFailing(ctx, round, 'intake', found);
  const prepared = await sub.store.read<Prepared>('prepare');
  if (prepared === undefined) return stillFailing(ctx, round, 'prepare', 'the prepare result is missing');
  const clusters = knownClusters(found.clusters, found.windowsOnly, scope);
  await repairStep(sub);
  const reported = await reportStepBody(sub);
  await ctx.store.write('watch-known', { sha: prepared.sha, clusters });
  ctx.config.log.event('watch.patient_recovered', { repo: ctx.patient.upstream, round, sha: prepared.sha, clusters: found.clusters.length, windowsOnly: clusters.length, opened: reported.opened.length });
  return { attempted: true, recovered: true, opened: reported.opened.length };
}
