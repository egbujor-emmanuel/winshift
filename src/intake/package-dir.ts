/**
 * `packageDir`: where, inside a repository, the package under test lives (a monorepo). It goes on a command line and
 * into a workflow file, so it must be a plain relative POSIX path: no `..`, no leading `/` or `-`, no NUL, no backslash.
 */
import { join } from 'node:path';

const MAX_LENGTH = 200;

/** `undefined` when `value` is usable, else why not. */
export function packageDirProblem(value: unknown): string | undefined {
  if (typeof value !== 'string' || value === '') return 'must be a non-empty string';
  if (value.length > MAX_LENGTH) return `is longer than ${MAX_LENGTH} characters`;
  if (value.includes('\0')) return 'must not contain a NUL character';
  if (/[\u0000-\u001f\u007f]/.test(value)) return 'must not contain control characters';
  if (value.includes('\\')) return 'must use forward slashes';
  if (value.startsWith('/') || /^[A-Za-z]:/.test(value)) return 'must be relative to the repository, not absolute';
  if (value.startsWith('-')) return 'must not start with "-"';
  const parts = value.split('/');
  if (parts.includes('..')) return 'must not contain ".."';
  if (parts.some((part) => part === '' || part === '.')) return 'must not hold empty or "." segments';
  return undefined;
}

/** Returns `value` when it is a usable package directory; throws a `TypeError` that names `what` otherwise. */
export function assertPackageDir(value: unknown, what = 'packageDir'): string {
  const problem = packageDirProblem(value);
  if (problem !== undefined) throw new TypeError(`${what} ${problem}: ${JSON.stringify(value)}`);
  return value as string;
}

/** The absolute directory of the package: `repoDir` itself when there is no `packageDir`. */
export function packageCwd(repoDir: string, packageDir: string | undefined): string {
  return packageDir === undefined ? repoDir : join(repoDir, ...assertPackageDir(packageDir).split('/'));
}
