/**
 * Where git is: `WINSHIFT_GIT`, else a fixed install location. PATH is never searched, so a `git.exe` planted in a
 * writable PATH directory (or in the patient's own folder on Windows) cannot run in place of the real one.
 */
import { existsSync } from 'node:fs';
import { posix, win32 } from 'node:path';
import { GitError } from './git-error.ts';

const HINT = 'set WINSHIFT_GIT to the absolute path of git';

function windowsCandidates(env: NodeJS.ProcessEnv): string[] {
  const roots = [env.ProgramFiles || 'C:\\Program Files'];
  const x86 = env['ProgramFiles(x86)'];
  if (x86 !== undefined && x86 !== '') roots.push(x86);
  return roots.map((root) => win32.join(root, 'Git', 'cmd', 'git.exe'));
}

/** Absolute path of git; throws a `GitError` that says how to fix it. `exists` is injectable for tests. */
export function resolveGitBinary(env: NodeJS.ProcessEnv, platform: string, exists: (path: string) => boolean = existsSync): string {
  const windows = platform === 'win32';
  const configured = env.WINSHIFT_GIT;
  if (configured !== undefined && configured !== '') {
    if (!(windows ? win32 : posix).isAbsolute(configured)) throw new GitError(`WINSHIFT_GIT must be an absolute path, got ${JSON.stringify(configured)}`);
    if (!exists(configured)) throw new GitError(`WINSHIFT_GIT does not exist: ${configured}`);
    return configured;
  }
  const candidates = windows ? windowsCandidates(env) : ['/usr/bin/git', '/usr/local/bin/git'];
  const found = candidates.find((candidate) => exists(candidate));
  if (found === undefined) throw new GitError(`git was not found in ${candidates.join(' or ')}, and PATH is not searched: ${HINT}`);
  return found;
}

let cached: string | undefined;

/** `resolveGitBinary` for this process, resolved once. A failure is not cached. */
export function gitBinary(): string {
  cached ??= resolveGitBinary(process.env, process.platform);
  return cached;
}
