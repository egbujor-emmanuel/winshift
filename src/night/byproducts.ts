/**
 * Files a patient's own test run leaves in the clone (fixtures it creates and never removes). After the baseline Intake
 * they are untracked in the clone; each goes into the clone's `info/exclude`, so `git add -A` in a fix worktree skips it
 * and the fix commit holds only the real fix. The `node_modules` links we put in the clone ourselves are not byproducts.
 */
import { posix } from 'node:path';
import type { RunLog } from '../log/events.ts';
import { git } from '../witness/git.ts';
import { ensureAllExcluded, excludeEntry, excludedPaths } from './info-exclude.ts';

/** Ours (the dependency links and what an install put there), never a byproduct. */
function isDependencyPath(path: string): boolean {
  return path.split('/').includes('node_modules');
}

/** A path that a line-based exclude file can name: no line break in it. */
function isExpressible(path: string): boolean {
  return path !== '' && !/[\r\n]/.test(path);
}

/** The clone's untracked, not yet ignored files. */
async function untracked(repoDir: string): Promise<string[]> {
  const out = await git(['ls-files', '--others', '--exclude-standard', '-z'], { cwd: repoDir });
  return out.split('\0').filter((path) => isExpressible(path) && !isDependencyPath(path));
}

/** Exclude every untracked file of the clone. Idempotent: a second run finds nothing new. Returns how many it found. */
export async function excludeByproducts(repoDir: string, log: RunLog, repo: string): Promise<number> {
  const found = await untracked(repoDir);
  if (found.length === 0) return 0;
  await ensureAllExcluded(repoDir, found.map(excludeEntry));
  log.event('intake.byproducts_excluded', { repo, count: found.length });
  return found.length;
}

/** The byproduct paths of the clone: the literal entries of its `info/exclude`, without the dependency links. */
export async function byproductPaths(repoDir: string): Promise<Set<string>> {
  const paths = await excludedPaths(repoDir);
  return new Set(paths.filter((path) => !isDependencyPath(path)).map((path) => posix.normalize(path)));
}
