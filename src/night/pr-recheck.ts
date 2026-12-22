/**
 * Watch round, step 3: recheck the open draft PRs when upstream moved. The fix branch of an accepted cluster is rebased
 * onto the new upstream commit in its worktree. A clean rebase reruns the Inspector's `cluster-tests` and `anti-cheat`,
 * pushes with `--force-with-lease` to our fork (journaled, and only after `assertOwnFork`) and logs `pr.rechecked`; a
 * conflict is aborted, leaves the branch alone and logs `pr.conflict`. `recheck-<cluster>-<commit>` in the cluster's
 * store marks a finished recheck, so a resumed night never repeats one.
 */
import { join } from 'node:path';
import type { Cluster } from '../diagnose/cluster.ts';
import { runSideEffects } from '../durable/journal.ts';
import { IDENTITY, ensureWorktree, fixBranchName } from '../fix/worktree.ts';
import { inspectRebased } from '../inspect/inspector.ts';
import { assertOwnFork, loginOf, pushStep } from '../report/reporter.ts';
import { testKey } from '../witness/compare.ts';
import { git } from '../witness/git.ts';
import { tokenFromEnv } from '../witness/github.ts';
import { parseRepoName } from '../witness/repo-name.ts';
import { forkOfPr, githubClientOf } from './fixed-comment.ts';
import type { PrRecord } from './fixed-comment.ts';
import type { Prepared } from './install.ts';
import { patientSlug } from './paths.ts';
import type { Recorded } from './patient-flow.ts';
import { completedIntake, intakeOptions, linuxWitnessFor } from './patient-steps.ts';
import type { Completed, PatientCtx, WitnessStepResult } from './patient-steps.ts';
import { loadKnown, scopeCtx } from './watch-known.ts';
import type { KnownCluster } from './watch-known.ts';

export interface RecheckResult {
  rechecked: number;
  conflicts: number;
}

interface Subject {
  outcome: Recorded;
  pr: PrRecord;
  prepared: Prepared;
  cluster: Cluster;
  windows: Completed;
}

/** What a recheck needs from the cluster's store, or `undefined` when it is not an accepted cluster with a draft PR. */
async function subjectOf(sctx: PatientCtx, id: string): Promise<Subject | undefined> {
  const outcome = await sctx.store.read<Recorded>(`cluster-${id}`);
  const pr = await sctx.store.read<PrRecord>(`pr-${id}`);
  const prepared = await sctx.store.read<Prepared>('prepare');
  const found = await sctx.store.read<{ clusters?: Cluster[] }>('clusters');
  const witness = await sctx.store.read<WitnessStepResult | { skipped: string }>('witness');
  const windows = await completedIntake(sctx);
  const whole = found?.clusters?.find((cluster) => cluster.id === id);
  if (outcome?.status !== 'accepted' || pr === undefined || prepared === undefined || whole === undefined || witness === undefined || 'skipped' in witness || typeof windows === 'string') return undefined;
  const wanted = new Set(witness.windowsOnly);
  return { outcome, pr, prepared, windows, cluster: { ...whole, failures: whole.failures.filter((failure) => wanted.has(testKey(failure))) } };
}

/** Rebase the worktree's branch onto `head`; a failed rebase is aborted so the branch stays as it was. */
async function rebase(worktreeDir: string, head: string): Promise<{ ok: true } | { ok: false; detail: string }> {
  try {
    await git(['-c', 'commit.gpgsign=false', 'rebase', head], { cwd: worktreeDir, env: IDENTITY });
    return { ok: true };
  } catch (error) {
    await git(['rebase', '--abort'], { cwd: worktreeDir }).catch(() => undefined);
    return { ok: false, detail: error instanceof Error ? error.message : String(error) };
  }
}

/** Push the rebased head to our fork with a lease on what the fork has. Journaled per upstream commit. */
async function pushRebased(ctx: PatientCtx, subject: Subject, clusterId: string, headSha: string, upstreamSha: string): Promise<void> {
  const fork = forkOfPr(subject.pr);
  if (fork === undefined) throw new Error(`the pull request ${subject.pr.url} is not on github.com: no push`);
  const { config, patient } = ctx;
  const upstream = parseRepoName(patient.upstream).fullName;
  const client = githubClientOf(ctx);
  const input = { repoDir: ctx.repoDir, branch: fixBranchName(clusterId), headSha, ...(config.github.pushUrl === undefined ? {} : { pushUrl: config.github.pushUrl }), token: tokenFromEnv(config.env) };
  const receipt = await runSideEffects({
    journalDir: config.paths.journalDir,
    taskId: `recheck:${upstream}:${clusterId}`,
    epochId: `head-${upstreamSha.slice(0, 12)}`,
    repo: upstream,
    clusterId,
    idempotencyKeyFor: (stepId) => `winshift:recheck:${upstream}:${clusterId}:${upstreamSha.slice(0, 12)}:${stepId}`,
    takeOverStepIds: ['push'],
    steps: [{ stepId: 'push', handler: async () => {
      assertOwnFork(await loginOf(client), fork, patient.upstream);
      return { result: await pushStep(input, { fullName: fork }) };
    } }],
  });
  const failed = receipt.steps.find((step) => step.status === 'failed');
  if (failed !== undefined) throw new Error(`the push to ${fork} failed: ${failed.error ?? 'the step failed'}`);
}

async function recheckOne(ctx: PatientCtx, round: number, head: string, known: KnownCluster): Promise<'rechecked' | 'conflict' | undefined> {
  const sctx = scopeCtx(ctx, known.scope);
  const marker = `recheck-${known.id}-${head.slice(0, 12)}`;
  const subject = await subjectOf(sctx, known.id);
  if (subject === undefined || subject.prepared.sha === head || (await sctx.store.read(marker)) !== undefined) return undefined;
  const { config, patient } = ctx;
  config.phase(`${patient.upstream} recheck ${known.id}`);
  const dir = join(config.paths.worktreesDir, patientSlug(patient.upstream), known.id);
  const tree = await ensureWorktree(ctx.repoDir, dir, known.id, subject.prepared.sha);
  if (!tree.ok) throw new Error(tree.detail);
  const base = { repo: patient.upstream, round, clusterId: known.id, sha: head };
  const moved = await rebase(dir, head);
  if (!moved.ok) {
    config.log.event('pr.conflict', { ...base, status: 'conflict', detail: moved.detail.slice(0, 300) });
    await sctx.store.write(marker, { status: 'conflict' });
    return 'conflict';
  }
  const headSha = await git(['rev-parse', 'HEAD'], { cwd: dir });
  const checks = await inspectRebased({ cluster: subject.cluster, sha: head, headSha, worktreeDir: dir, runDir: join(sctx.evidenceDir, 'recheck', head.slice(0, 7), known.id), baseline: subject.windows, options: intakeOptions(sctx), witness: linuxWitnessFor(sctx, subject.prepared) });
  await pushRebased(ctx, subject, known.id, headSha, head);
  await sctx.store.write(`cluster-${known.id}`, { ...subject.outcome, headSha });
  const status = checks.every((check) => check.status === 'passed') ? 'passing' : 'failing';
  config.log.event('pr.rechecked', { ...base, status, headSha, checks: checks.map((check) => `${check.name}:${check.status}`) });
  await sctx.store.write(marker, { status, headSha });
  return 'rechecked';
}

/** Recheck every followed cluster with a draft PR against upstream commit `head`. One cluster's problem never stops the others. */
export async function recheckPrs(ctx: PatientCtx, round: number, head: string): Promise<RecheckResult> {
  const result: RecheckResult = { rechecked: 0, conflicts: 0 };
  const known = await loadKnown(ctx);
  for (const cluster of known?.clusters ?? []) {
    try {
      const done = await recheckOne(ctx, round, head, cluster);
      if (done === 'rechecked') result.rechecked += 1;
      if (done === 'conflict') result.conflicts += 1;
    } catch (error) {
      ctx.config.log.event('step.failed', { repo: ctx.patient.upstream, step: 'recheck', round, clusterId: cluster.id, error: error instanceof Error ? error.message : String(error) });
    }
  }
  return result;
}
