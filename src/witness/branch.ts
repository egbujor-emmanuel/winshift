/**
 * The witness branch: `winshift/witness/<sha7>` is the patient commit plus one commit that only writes the witness
 * workflow, pushed to our fork. The commit is built with git plumbing, so the clone's working tree and HEAD are
 * untouched, and it is deterministic (fixed author, the patient commit's date), so the same inputs give the same
 * commit and a second call finds it on the fork and pushes nothing.
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { git, GitError, tokenEnvironment } from './git.ts';
import { isFullSha } from './repo-name.ts';
import { WITNESS_WORKFLOW_PATH } from './workflow.ts';

export interface PushOptions {
  /** A local clone of the patient that holds the commit. */
  repoDir: string;
  /** The rendered workflow file. */
  workflow: string;
  token?: string;
  /** Where to push; defaults to `https://github.com/<fork>.git`. Tests push to a local bare repository. */
  pushUrl?: string;
}

export type PushResult =
  | { ok: true; branch: string; headSha: string; pushed: boolean }
  | { ok: false; detail: string };

export function witnessBranchName(sha: string): string {
  if (!isFullSha(sha)) throw new TypeError('the patient commit must be a full 40-character lowercase SHA');
  return `winshift/witness/${sha.slice(0, 7)}`;
}

const IDENTITY = { name: 'WinShift', email: 'winshift@users.noreply.github.com' };

interface Built {
  commit: string;
  blob: string;
}

/** The witness commit on top of `sha`, written to the object database only. */
async function buildCommit(repoDir: string, sha: string, workflow: string): Promise<Built> {
  const scratch = await mkdtemp(join(tmpdir(), 'winshift-witness-'));
  try {
    const file = join(scratch, 'workflow.yml');
    await writeFile(file, workflow);
    const blob = await git(['hash-object', '-w', '--no-filters', '--', file], { cwd: repoDir });
    const index = { GIT_INDEX_FILE: join(scratch, 'index') };
    await git(['read-tree', sha], { cwd: repoDir, env: index });
    await git(['update-index', '--add', '--cacheinfo', `100644,${blob},${WITNESS_WORKFLOW_PATH}`], { cwd: repoDir, env: index });
    const tree = await git(['write-tree'], { cwd: repoDir, env: index });
    const date = await git(['log', '-1', '--format=%cI', sha], { cwd: repoDir });
    const env = { GIT_AUTHOR_NAME: IDENTITY.name, GIT_AUTHOR_EMAIL: IDENTITY.email, GIT_AUTHOR_DATE: date, GIT_COMMITTER_NAME: IDENTITY.name, GIT_COMMITTER_EMAIL: IDENTITY.email, GIT_COMMITTER_DATE: date };
    const commit = await git(['-c', 'commit.gpgsign=false', 'commit-tree', tree, '-p', sha, '-m', 'chore: add the WinShift witness workflow'], { cwd: repoDir, env });
    return { commit, blob };
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

/** The commit the fork already has on the branch, or `undefined`. */
async function remoteHead(repoDir: string, url: string, branch: string, options: PushOptions): Promise<string | undefined> {
  const out = await git(['ls-remote', url, `refs/heads/${branch}`], { cwd: repoDir, env: tokenEnvironment(options.token, url), ...(options.token === undefined ? {} : { token: options.token }) });
  const [head] = out.split(/\s+/);
  return head !== undefined && isFullSha(head) ? head : undefined;
}

/** Is the fork's branch already the patient commit plus this workflow? Any doubt answers no. */
async function remoteHasWorkflow(repoDir: string, url: string, branch: string, sha: string, blob: string, options: PushOptions): Promise<boolean> {
  const opts = { cwd: repoDir, env: tokenEnvironment(options.token, url), ...(options.token === undefined ? {} : { token: options.token }) };
  try {
    await git(['fetch', '--no-tags', url, `refs/heads/${branch}`], opts);
    const parent = await git(['rev-parse', 'FETCH_HEAD^'], opts);
    const file = await git(['rev-parse', `FETCH_HEAD:${WITNESS_WORKFLOW_PATH}`], opts);
    return parent === sha && file === blob;
  } catch (error) {
    if (error instanceof GitError) return false;
    throw error;
  }
}

async function decide(repoDir: string, url: string, branch: string, sha: string, built: Built, options: PushOptions): Promise<{ headSha: string; push: boolean; lease?: string }> {
  const remote = await remoteHead(repoDir, url, branch, options);
  if (remote === undefined) return { headSha: built.commit, push: true };
  if (remote === built.commit || (await remoteHasWorkflow(repoDir, url, branch, sha, built.blob, options))) return { headSha: remote, push: false };
  return { headSha: built.commit, push: true, lease: remote };
}

/** Put the witness branch for `sha` on the fork, unless it is already there with this workflow. */
export async function pushWitnessBranch(fork: { fullName: string }, sha: string, options: PushOptions): Promise<PushResult> {
  const branch = witnessBranchName(sha);
  const repoDir = resolve(options.repoDir);
  const url = options.pushUrl ?? `https://github.com/${fork.fullName}.git`;
  const opts = { cwd: repoDir, ...(options.token === undefined ? {} : { token: options.token }) };
  try {
    await git(['cat-file', '-e', `${sha}^{commit}`], opts);
    const built = await buildCommit(repoDir, sha, options.workflow);
    const plan = await decide(repoDir, url, branch, sha, built, options);
    await git(['update-ref', `refs/heads/${branch}`, plan.headSha], opts);
    if (plan.push) {
      const force = plan.lease === undefined ? [] : [`--force-with-lease=refs/heads/${branch}:${plan.lease}`];
      await git(['push', ...force, url, `refs/heads/${branch}:refs/heads/${branch}`], { ...opts, env: tokenEnvironment(options.token, url) });
    }
    return { ok: true, branch, headSha: plan.headSha, pushed: plan.push };
  } catch (error) {
    if (error instanceof GitError) return { ok: false, detail: error.message };
    throw error;
  }
}
