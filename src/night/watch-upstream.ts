/**
 * Watch round, step 2: watch upstream. `git ls-remote` tells the default branch's commit; when it moved since the last
 * look, the patient goes through prepare -> intake -> flaky -> clusters -> witness at that commit (`upstream-pass.ts`).
 * Compared by test key with the clusters known so far this gives `watch.new_failures`, `watch.fixed_upstream` and
 * `watch.unchanged`. A cluster whose tests pass now is marked `fixed-upstream` and its draft PR gets a comment (our fork
 * only). Clusters of a new id go to the Fixer like in the first pass. The commit looked at is stored under the round, so
 * a night killed in the middle repeats the same pass; the known state moves on only when the pass is complete.
 * After the PR recheck the draft PRs are tidied (`pr-tidy.ts`): test byproducts leave the fix branch.
 */
import { repairStep } from './patient-flow.ts';
import { reportStepBody } from './report-step.ts';
import type { PatientCtx } from './patient-steps.ts';
import { commentFixedUpstream } from './fixed-comment.ts';
import type { PrRecord } from './fixed-comment.ts';
import { recheckPrs } from './pr-recheck.ts';
import { tidyPrs } from './pr-tidy.ts';
import { runPass } from './upstream-pass.ts';
import type { PassFindings } from './upstream-pass.ts';
import { diffPass, knownClusters, loadKnown, passCtx, passScope, scopeStore, upstreamHead } from './watch-known.ts';
import type { Diff, Known } from './watch-known.ts';
import { onceInRound } from './watch-state.ts';

export interface UpstreamResult {
  changed: boolean;
  newFailures: number;
  fixedUpstream: number;
  opened: number;
  rechecked: number;
}

const NONE: UpstreamResult = { changed: false, newFailures: 0, fixedUpstream: 0, opened: 0, rechecked: 0 };

function logDiff(ctx: PatientCtx, round: number, sha: string, diff: Diff): void {
  const { log } = ctx.config;
  const base = { repo: ctx.patient.upstream, round, sha };
  log.event('watch.new_failures', { ...base, count: diff.newKeys.length });
  log.event('watch.fixed_upstream', { ...base, count: diff.fixed.reduce((sum, cluster) => sum + cluster.keys.length, 0), clusters: diff.fixed.map((cluster) => cluster.id) });
  log.event('watch.unchanged', { ...base, count: diff.unchanged });
}

/** Mark the fixed clusters and comment on their draft PRs. */
async function markFixed(ctx: PatientCtx, diff: Diff, sha: string): Promise<void> {
  for (const cluster of diff.fixed) {
    const pr = await scopeStore(ctx, cluster.scope).read<PrRecord>(`pr-${cluster.id}`);
    const commented = pr === undefined ? false : await commentFixedUpstream(ctx, cluster.id, pr, sha);
    await ctx.store.write(`fixed-upstream-${cluster.id}`, { sha, pr: pr?.url ?? null, commented });
    ctx.config.log.event('cluster.fixed_upstream', { repo: ctx.patient.upstream, clusterId: cluster.id, sha, ...(pr === undefined ? {} : { pr: pr.url, commented }) });
  }
}

/** Repair only the clusters whose id no earlier pass knew: a known id gets a marker the repair step skips. */
async function repairNew(sub: PatientCtx, known: Known, found: PassFindings): Promise<string[]> {
  const ids = new Set(known.clusters.map((cluster) => cluster.id));
  for (const cluster of found.clusters) {
    if (ids.has(cluster.id) && (await sub.store.read(`cluster-${cluster.id}`)) === undefined) await sub.store.write(`cluster-${cluster.id}`, { status: 'known', detail: 'a cluster of an earlier pass' });
  }
  const repaired = await repairStep(sub);
  return 'clusters' in repaired ? repaired.clusters : [];
}

function nextKnown(sha: string, known: Known, diff: Diff, found: PassFindings): Known {
  const ids = new Set(known.clusters.map((cluster) => cluster.id));
  const fresh = knownClusters(found.clusters.filter((cluster) => !ids.has(cluster.id)), found.windowsOnly, passScope(sha));
  return { sha, clusters: [...diff.stillFailing, ...fresh] };
}

async function newCommit(ctx: PatientCtx, round: number, sha: string, known: Known): Promise<UpstreamResult> {
  const sub = passCtx(ctx, sha);
  const found = await runPass(sub);
  if (typeof found === 'string') {
    ctx.config.log.event('step.failed', { repo: ctx.patient.upstream, step: 'watch-upstream', round, error: `upstream ${sha.slice(0, 7)}: ${found}` });
    await ctx.store.write('watch-known', { ...known, sha });
    return { ...NONE, changed: true };
  }
  return passDone(ctx, round, sha, known, found, sub);
}

async function passDone(ctx: PatientCtx, round: number, sha: string, known: Known, found: PassFindings, sub: PatientCtx): Promise<UpstreamResult> {
  const diff = diffPass(known, found.failing, found.windowsOnly);
  logDiff(ctx, round, sha, diff);
  await markFixed(ctx, diff, sha);
  await repairNew(sub, known, found);
  const reported = await reportStepBody(sub);
  await ctx.store.write('watch-known', nextKnown(sha, known, diff, found));
  return { changed: true, newFailures: diff.newKeys.length, fixedUpstream: diff.fixed.length, opened: reported.opened.length, rechecked: 0 };
}

/** Look at upstream for one patient in `round`. A patient pinned to a commit in `patients.json` is not watched. */
export async function watchUpstream(ctx: PatientCtx, round: number): Promise<UpstreamResult> {
  const result = await lookAndRecheck(ctx, round);
  await tidyPrs(ctx, round);
  return result;
}

async function lookAndRecheck(ctx: PatientCtx, round: number): Promise<UpstreamResult> {
  if (ctx.patient.sha !== undefined) return NONE;
  const known = await loadKnown(ctx);
  if (known === undefined) return NONE;
  const { sha } = await onceInRound(ctx.store, `watch-${round}-head`, async () => ({ sha: await upstreamHead(ctx) }));
  const looked = sha === known.sha ? NONE : await newCommit(ctx, round, sha, known);
  const rechecks = await recheckPrs(ctx, round, sha);
  return { ...looked, rechecked: rechecks.rechecked + rechecks.conflicts };
}
