/**
 * Which test runner keys of a `package.json` a fix changed. A diff without context cannot say which top-level key a
 * changed line belongs to, so the Inspector reads both versions of the file and compares the runner keys.
 */
import { git } from '../witness/git.ts';
import type { FilePatch } from './patch.ts';
import { RUNNER_KEYS } from './runner-config.ts';

function parseObject(text: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/** The runner keys whose value is added, removed or different in `after`; `undefined` when either text is not a JSON object. */
export function changedRunnerKeys(before: string, after: string): string[] | undefined {
  const old = parseObject(before);
  const now = parseObject(after);
  if (old === undefined || now === undefined) return undefined;
  return RUNNER_KEYS.filter((key) => JSON.stringify(old[key]) !== JSON.stringify(now[key]));
}

async function show(dir: string, ref: string, path: string): Promise<string | undefined> {
  try {
    return await git(['show', `${ref}:${path}`], { cwd: dir });
  } catch {
    return undefined;
  }
}

/** The patches with `runnerKeys` set on every modified `package.json`. A file git cannot show keeps only its key lines. */
export async function withRunnerKeys(files: readonly FilePatch[], worktreeDir: string, sha: string): Promise<FilePatch[]> {
  return Promise.all(files.map(async (file) => {
    if (file.status !== 'M' || file.path.split('/').pop() !== 'package.json') return file;
    const [before, after] = await Promise.all([show(worktreeDir, sha, file.path), show(worktreeDir, 'HEAD', file.path)]);
    const keys = before === undefined || after === undefined ? undefined : changedRunnerKeys(before, after);
    return keys === undefined ? file : { ...file, runnerKeys: keys };
  }));
}
