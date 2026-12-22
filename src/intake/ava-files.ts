/**
 * AVA's TAP output names no test file. When the project has exactly one file that AVA's default globs would run, every
 * file-less failure belongs to it. With two or more files (or an `ava.files` setting we do not evaluate) nothing is
 * guessed: the failures stay file-less and the cluster is judged by title.
 */
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { FailureRecord } from './types.ts';

const EXTENSION = /\.(?:js|cjs|mjs)$/;
const NOT_SEARCHED = new Set(['node_modules', '.git']);
const TEST_DIRS = new Set(['test', 'tests', '__tests__']);
const HELPER_DIRS = new Set(['fixture', 'fixtures', 'helper', 'helpers']);
const MAX_DEPTH = 6;

/** Whether AVA's default patterns pick this project-relative POSIX path. */
export function isDefaultAvaFile(path: string): boolean {
  if (!EXTENSION.test(path)) return false;
  const parts = path.split('/');
  const name = parts[parts.length - 1] ?? '';
  const dirs = parts.slice(0, -1);
  if (name.startsWith('_') || dirs.some((dir) => (dir.startsWith('_') && dir !== '__tests__') || HELPER_DIRS.has(dir))) return false;
  const bare = name.replace(EXTENSION, '');
  if (bare === 'test' && (dirs.length === 0 || (dirs.length === 1 && (dirs[0] === 'src' || dirs[0] === 'source')))) return true;
  if (bare.startsWith('test-') || bare.endsWith('.test') || bare.endsWith('.spec')) return true;
  return dirs.some((dir) => TEST_DIRS.has(dir));
}

async function walk(root: string, relative: string, depth: number, found: string[]): Promise<void> {
  const entries = await readdir(join(root, relative), { withFileTypes: true });
  for (const entry of entries) {
    const path = relative === '' ? entry.name : `${relative}/${entry.name}`;
    if (entry.isDirectory()) {
      if (depth < MAX_DEPTH && !NOT_SEARCHED.has(entry.name)) await walk(root, path, depth + 1, found);
    } else if (isDefaultAvaFile(path)) found.push(path);
  }
}

async function hasOwnFilesSetting(projectDir: string): Promise<boolean> {
  const names = await readdir(projectDir);
  if (names.some((name) => name.startsWith('ava.config.'))) return true;
  const pkg: unknown = JSON.parse(await readFile(join(projectDir, 'package.json'), 'utf8'));
  const ava = typeof pkg === 'object' && pkg !== null ? (pkg as { ava?: unknown }).ava : undefined;
  return typeof ava === 'object' && ava !== null && 'files' in ava;
}

/** The one test file AVA would run in `projectDir`, or `undefined` when there are none, several, or the project says its own. */
export async function soleAvaFile(projectDir: string): Promise<string | undefined> {
  try {
    if (await hasOwnFilesSetting(projectDir)) return undefined;
    const found: string[] = [];
    await walk(projectDir, '', 0, found);
    return found.length === 1 ? found[0] : undefined;
  } catch {
    return undefined;
  }
}

/** `failures` with the sole test file filled in for the records that name none. */
export async function fillSoleFile(failures: FailureRecord[], projectDir: string): Promise<FailureRecord[]> {
  if (!failures.some((failure) => failure.file === '')) return failures;
  const sole = await soleAvaFile(projectDir);
  if (sole === undefined) return failures;
  return failures.map((failure) => (failure.file === '' ? { ...failure, file: sole } : failure));
}
