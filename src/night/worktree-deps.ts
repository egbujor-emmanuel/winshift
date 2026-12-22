/**
 * A fix worktree has no `node_modules`. Link the clone's one in (a junction on Windows, which needs no privilege) and
 * keep it out of the fix commit through the clone's `info/exclude`, which every worktree of the clone shares.
 */
import { existsSync } from 'node:fs';
import { appendFile, readFile, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { git } from '../witness/git.ts';

const ENTRY = '/node_modules';

async function excludeFile(repoDir: string): Promise<string> {
  return git(['rev-parse', '--path-format=absolute', '--git-path', 'info/exclude'], { cwd: repoDir });
}

async function ensureExcluded(repoDir: string): Promise<void> {
  const file = await excludeFile(repoDir);
  const text = await readFile(file, 'utf8').catch(() => '');
  if (text.split(/\r?\n/).includes(ENTRY)) return;
  await appendFile(file, `${text === '' || text.endsWith('\n') ? '' : '\n'}${ENTRY}\n`);
}

/** Idempotent. Does nothing when the clone has no `node_modules` or the worktree already has one. */
export async function linkNodeModules(repoDir: string, worktreeDir: string): Promise<'linked' | 'present' | 'none'> {
  const source = join(repoDir, 'node_modules');
  if (!existsSync(source)) return 'none';
  const target = join(worktreeDir, 'node_modules');
  if (existsSync(target)) return 'present';
  await ensureExcluded(repoDir);
  await symlink(source, target, 'junction');
  return 'linked';
}
