/**
 * A fix worktree has no `node_modules`. Link the clone's one in (a junction on Windows, which needs no privilege) and
 * keep it out of the fix commit through the clone's `info/exclude`, which every worktree of the clone shares.
 */
import { existsSync } from 'node:fs';
import { symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { assertPackageDir } from '../intake/package-dir.ts';
import { ensureExcluded } from './info-exclude.ts';

/**
 * Idempotent. Does nothing when the clone has no `node_modules` or the worktree already has one. `packageDir` (a
 * monorepo package, validated POSIX path) links that package's own `node_modules` instead of the root one.
 */
export async function linkNodeModules(repoDir: string, worktreeDir: string, packageDir?: string): Promise<'linked' | 'present' | 'none'> {
  const parts = packageDir === undefined ? [] : assertPackageDir(packageDir).split('/');
  const source = join(repoDir, ...parts, 'node_modules');
  if (!existsSync(source)) return 'none';
  const target = join(worktreeDir, ...parts, 'node_modules');
  if (existsSync(target)) return 'present';
  await ensureExcluded(repoDir, `/${[...parts, 'node_modules'].join('/')}`);
  await symlink(source, target, 'junction');
  return 'linked';
}
