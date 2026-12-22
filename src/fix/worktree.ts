/**
 * The Fixer's git worktree on branch `winshift/<cluster-id>`, created from the patient commit. Every step looks at
 * the world first: an existing worktree on the right branch is reused, an existing branch gets a worktree, and only
 * a missing branch is created. A branch that does not descend from the patient commit is refused, never reused.
 */
import { realpathSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { git, GitError } from '../witness/git.ts';
import { isFullSha } from '../witness/repo-name.ts';

const CLUSTER_ID = /^[A-Za-z0-9._-]+$/;
export const IDENTITY = { GIT_AUTHOR_NAME: 'WinShift', GIT_AUTHOR_EMAIL: 'winshift@users.noreply.github.com', GIT_COMMITTER_NAME: 'WinShift', GIT_COMMITTER_EMAIL: 'winshift@users.noreply.github.com' };

export type WorktreeResult = { ok: true; branch: string; created: boolean } | { ok: false; detail: string };

export function fixBranchName(clusterId: string): string {
  if (!CLUSTER_ID.test(clusterId)) throw new TypeError(`invalid cluster id ${JSON.stringify(clusterId)}`);
  return `winshift/${clusterId}`;
}

/** The path with 8.3 short names and links resolved when it exists (git prints long names; tmpdir() may give short ones). */
async function canonical(path: string): Promise<string> {
  try {
    return realpathSync.native(path);
  } catch {
    return resolve(path);
  }
}

async function sameDir(a: string, b: string): Promise<boolean> {
  const [left, right] = await Promise.all([canonical(a), canonical(b)]);
  return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right;
}

/** Branch checked out at `dir` according to `git worktree list --porcelain`, if `dir` is a worktree of the repository. */
async function branchAt(repoDir: string, dir: string): Promise<string | undefined> {
  const out = await git(['worktree', 'list', '--porcelain'], { cwd: repoDir });
  let path: string | undefined;
  for (const line of out.split(/\r?\n/)) {
    if (line.startsWith('worktree ')) path = line.slice('worktree '.length);
    else if (line.startsWith('branch ') && path !== undefined && (await sameDir(path, dir))) return line.slice('branch refs/heads/'.length);
  }
  return undefined;
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

async function branchExists(repoDir: string, branch: string): Promise<boolean> {
  try {
    await git(['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], { cwd: repoDir });
    return true;
  } catch (error) {
    if (error instanceof GitError) return false;
    throw error;
  }
}

async function descendsFrom(repoDir: string, branch: string, sha: string): Promise<boolean> {
  try {
    await git(['merge-base', '--is-ancestor', sha, `refs/heads/${branch}`], { cwd: repoDir });
    return true;
  } catch (error) {
    if (error instanceof GitError) return false;
    throw error;
  }
}

/** Make `worktreeDir` a worktree of `repoDir` on `winshift/<clusterId>`. Never throws for a git problem. */
export async function ensureWorktree(repoDir: string, worktreeDir: string, clusterId: string, sha: string): Promise<WorktreeResult> {
  if (!isFullSha(sha)) return { ok: false, detail: 'the patient commit must be a full 40-character lowercase SHA' };
  const branch = fixBranchName(clusterId);
  try {
    await git(['cat-file', '-e', `${sha}^{commit}`], { cwd: repoDir });
    const present = await branchAt(repoDir, worktreeDir);
    if (present === branch) return { ok: true, branch, created: false };
    if (present !== undefined || (await exists(worktreeDir))) return { ok: false, detail: `${worktreeDir} exists and is not a worktree on ${branch}` };
    if (await branchExists(repoDir, branch)) {
      if (!(await descendsFrom(repoDir, branch, sha))) return { ok: false, detail: `branch ${branch} exists and does not descend from ${sha}` };
      await git(['worktree', 'add', worktreeDir, branch], { cwd: repoDir });
      return { ok: true, branch, created: false };
    }
    await git(['worktree', 'add', '-b', branch, worktreeDir, sha], { cwd: repoDir });
    return { ok: true, branch, created: true };
  } catch (error) {
    if (error instanceof GitError) return { ok: false, detail: error.message };
    throw error;
  }
}

/** `git diff --stat` of the worktree against HEAD, new files included; empty text when git fails or nothing changed. */
export async function diffStat(worktreeDir: string): Promise<string> {
  try {
    await git(['add', '-A', '-N'], { cwd: worktreeDir });
    return await git(['diff', '--stat', 'HEAD'], { cwd: worktreeDir });
  } catch (error) {
    if (error instanceof GitError) return '';
    throw error;
  }
}

/** Commit whatever Tirion left in the worktree (new files included). Returns the head commit; no change, no commit. */
export async function commitWorktree(worktreeDir: string, message: string): Promise<{ ok: true; headSha: string; committed: boolean } | { ok: false; detail: string }> {
  try {
    const opts = { cwd: worktreeDir };
    await git(['add', '-A'], opts);
    const dirty = (await git(['status', '--porcelain'], opts)) !== '';
    if (dirty) await git(['-c', 'commit.gpgsign=false', 'commit', '-q', '-m', message], { ...opts, env: IDENTITY });
    return { ok: true, headSha: await git(['rev-parse', 'HEAD'], opts), committed: dirty };
  } catch (error) {
    if (error instanceof GitError) return { ok: false, detail: error.message };
    throw error;
  }
}
