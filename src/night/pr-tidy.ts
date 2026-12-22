/**
 * Watch round, after the PR recheck: a draft PR whose fix branch carries files a test run left behind (the patient's
 * fixtures, which `commitWorktree`'s `git add -A` swept in) loses them again. In the cluster's worktree the files the
 * branch changes against its base commit are intersected with the clone's excluded byproducts; any found are removed
 * from the index (`git rm --cached`) in one `chore:` commit, pushed to our fork (journaled, only after `assertOwnFork`)
 * and announced in one PR comment (hidden marker, our fork only). `tidy-<cluster>-<headSha>` in the cluster's store
 * marks the step: `committed` until the push and the comment are done, then `done`, so a resumed night neither repeats
 * nor loses it. A branch without byproducts is left alone and nothing is logged.
 */
import { join } from 'node:path';
import { IDENTITY, ensureWorktree, fixBranchName } from '../fix/worktree.ts';
import type { pushStep } from '../report/reporter.ts';
import { git, GitError } from '../witness/git.ts';
import { byproductPaths } from './byproducts.ts';
import { commentOnce } from './fixed-comment.ts';
import type { PrRecord } from './fixed-comment.ts';
import { pushToFork } from './fork-push.ts';
import { patientSlug } from './paths.ts';
import type { Recorded } from './patient-flow.ts';
import type { PatientCtx } from './patient-steps.ts';
import type { Prepared } from './install.ts';
import { loadKnown, scopeCtx } from './watch-known.ts';
import type { KnownCluster } from './watch-known.ts';

export const TIDY_MESSAGE = 'chore: keep test byproducts out of the fix';

export interface TidyDeps {
  /** Replaces the push itself (tests); `assertOwnFork` still runs first. */
  push?: typeof pushStep;
}

interface TidyState {
  status: 'committed' | 'done';
  removed: string[];
}

const SHOWN = 20;

export function tidyMarker(clusterId: string, sha: string): string {
  return `<!-- winshift:tidied:${clusterId}:${sha} -->`;
}

function tidyBody(clusterId: string, sha: string, removed: readonly string[]): string {
  const shown = removed.slice(0, SHOWN).map((path) => `\`${path.replaceAll('`', "'")}\``);
  const more = removed.length > SHOWN ? ` and ${removed.length - SHOWN} more` : '';
  return `${tidyMarker(clusterId, sha)}\nWinShift removed ${removed.length} file${removed.length === 1 ? '' : 's'} that the project's own test run had left behind and that had slipped into this fix: ${shown.join(', ')}${more}. The fix is otherwise unchanged.`;
}

async function branchHead(repoDir: string, branch: string): Promise<string | undefined> {
  try {
    return await git(['rev-parse', '--verify', '--quiet', `refs/heads/${branch}^{commit}`], { cwd: repoDir });
  } catch (error) {
    if (error instanceof GitError) return undefined;
    throw error;
  }
}

/** The files the fix branch adds or changes against `base` that are byproducts of the clone. */
async function carriedByproducts(repoDir: string, base: string, branch: string, byproducts: ReadonlySet<string>): Promise<string[]> {
  const out = await git(['diff', '--name-only', '--diff-filter=d', '-z', `${base}...refs/heads/${branch}`], { cwd: repoDir });
  return out.split('\0').filter((path) => byproducts.has(path));
}

async function commitRemoval(worktreeDir: string, paths: readonly string[]): Promise<string> {
  await git(['rm', '-r', '--cached', '--quiet', '--ignore-unmatch', '--', ...paths], { cwd: worktreeDir });
  await git(['-c', 'commit.gpgsign=false', 'commit', '-q', '-m', TIDY_MESSAGE], { cwd: worktreeDir, env: IDENTITY });
  return git(['rev-parse', 'HEAD'], { cwd: worktreeDir });
}

interface Target {
  outcome: Recorded;
  pr: PrRecord;
  prepared: Prepared;
}

/** What a tidy needs from the cluster's store, or `undefined` when it is not an accepted cluster with a draft PR. */
async function targetOf(sctx: PatientCtx, id: string): Promise<Target | undefined> {
  const outcome = await sctx.store.read<Recorded>(`cluster-${id}`);
  const pr = await sctx.store.read<PrRecord>(`pr-${id}`);
  const prepared = await sctx.store.read<Prepared>('prepare');
  return outcome?.status === 'accepted' && pr !== undefined && prepared !== undefined ? { outcome, pr, prepared } : undefined;
}

/** Make the tidy commit; `undefined` when the branch carries no byproduct. */
async function commitTidy(ctx: PatientCtx, id: string, target: Target, head: string, byproducts: ReadonlySet<string>): Promise<{ headSha: string; removed: string[] } | undefined> {
  const removed = await carriedByproducts(ctx.repoDir, target.prepared.sha, fixBranchName(id), byproducts);
  if (removed.length === 0) return undefined;
  const { config, patient } = ctx;
  config.phase(`${patient.upstream} tidy ${id}`);
  const dir = join(config.paths.worktreesDir, patientSlug(patient.upstream), id);
  const tree = await ensureWorktree(ctx.repoDir, dir, id, target.prepared.sha);
  if (!tree.ok) throw new Error(tree.detail);
  if ((await git(['rev-parse', 'HEAD'], { cwd: dir })) !== head) throw new Error(`the worktree ${dir} is not at ${head.slice(0, 7)}`);
  return { headSha: await commitRemoval(dir, removed), removed };
}

async function tidyOne(ctx: PatientCtx, round: number, known: KnownCluster, byproducts: ReadonlySet<string>, deps: TidyDeps): Promise<boolean> {
  const sctx = scopeCtx(ctx, known.scope);
  const target = await targetOf(sctx, known.id);
  const head = target === undefined ? undefined : await branchHead(ctx.repoDir, fixBranchName(known.id));
  if (target === undefined || head === undefined) return false;
  let headSha = head;
  let state = await sctx.store.read<TidyState>(`tidy-${known.id}-${head}`);
  if (state?.status === 'done') return false;
  if (state === undefined) {
    const made = await commitTidy(ctx, known.id, target, head, byproducts);
    if (made === undefined) return false;
    headSha = made.headSha;
    state = { status: 'committed', removed: made.removed };
    await sctx.store.write(`tidy-${known.id}-${headSha}`, state);
  }
  // A failed side effect stays failed inside its journal epoch: every round gets its own, and both steps look at the world first.
  const tag = `r${round}-${headSha.slice(0, 12)}`;
  await pushToFork(ctx, { clusterId: known.id, pr: target.pr, headSha, kind: 'tidy', epoch: `tidy-${tag}`, tag, ...(deps.push === undefined ? {} : { push: deps.push }) });
  await commentOnce(ctx, known.id, target.pr, { kind: 'tidy-comment', epoch: `tidy-${tag}`, tag, mark: tidyMarker(known.id, headSha), body: tidyBody(known.id, headSha, state.removed) });
  await sctx.store.write(`tidy-${known.id}-${headSha}`, { status: 'done', removed: state.removed });
  ctx.config.log.event('pr.tidied', { repo: ctx.patient.upstream, clusterId: known.id, number: target.pr.number, removed: state.removed });
  return true;
}

/** Tidy every followed cluster with a draft PR. One cluster's problem never stops the others. Returns how many branches were tidied. */
export async function tidyPrs(ctx: PatientCtx, round: number, deps: TidyDeps = {}): Promise<number> {
  const known = await loadKnown(ctx);
  if (known === undefined || known.clusters.length === 0) return 0;
  const byproducts = await byproductPaths(ctx.repoDir);
  if (byproducts.size === 0) return 0;
  let tidied = 0;
  for (const cluster of known.clusters) {
    try {
      if (await tidyOne(ctx, round, cluster, byproducts, deps)) tidied += 1;
    } catch (error) {
      ctx.config.log.event('step.failed', { repo: ctx.patient.upstream, step: 'tidy', round, clusterId: cluster.id, error: error instanceof Error ? error.message : String(error) });
    }
  }
  return tidied;
}
