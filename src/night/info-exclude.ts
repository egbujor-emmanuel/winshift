/**
 * The clone's `info/exclude`, which every worktree of the clone shares: a path listed there stays out of `git add -A`
 * in a fix worktree. Entries are anchored, literal gitignore patterns (`/dir/file`, with `\`, `*`, `?`, `[` escaped).
 */
import { mkdir, readFile, appendFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { git } from '../witness/git.ts';

export async function excludeFile(repoDir: string): Promise<string> {
  return git(['rev-parse', '--path-format=absolute', '--git-path', 'info/exclude'], { cwd: repoDir });
}

/** The gitignore line that matches exactly `path` (a POSIX path relative to the clone's root). */
export function excludeEntry(path: string): string {
  const escaped = path
    .replace(/[\\*?[]/g, '\\$&')
    .replace(/^[#!]/, '\\$&');
  return `/${escapeTrailingSpaces(escaped)}`;
}

/** Escapes each trailing ASCII space (not tabs or other blanks), without a regular expression. */
function escapeTrailingSpaces(text: string): string {
  let end = text.length;
  while (end > 0 && text.charCodeAt(end - 1) === 0x20) end -= 1;
  return `${text.slice(0, end)}${'\\ '.repeat(text.length - end)}`;
}

/** The literal path an anchored entry names, or `undefined` for a comment, a wildcard, a directory or an unanchored line. */
export function literalOf(line: string): string | undefined {
  if (!line.startsWith('/') || line.endsWith('/')) return undefined;
  let path = '';
  for (let at = 1; at < line.length; at += 1) {
    const char = line.charAt(at);
    if (char === '\\') {
      at += 1;
      if (at >= line.length) return undefined;
      path += line.charAt(at);
    } else if (char === '*' || char === '?' || char === '[') {
      return undefined;
    } else {
      path += char;
    }
  }
  return path === '' ? undefined : path;
}

async function readLines(file: string): Promise<{ text: string; lines: string[] }> {
  const text = await readFile(file, 'utf8').catch(() => '');
  return { text, lines: text.split(/\r?\n/) };
}

/** Add the entries that are not there yet, once each. Returns the entries this call added. */
export async function ensureAllExcluded(repoDir: string, entries: readonly string[]): Promise<string[]> {
  const file = await excludeFile(repoDir);
  const { text, lines } = await readLines(file);
  const known = new Set(lines);
  const added: string[] = [];
  for (const entry of entries) {
    if (known.has(entry)) continue;
    known.add(entry);
    added.push(entry);
  }
  if (added.length === 0) return added;
  await mkdir(dirname(file), { recursive: true });
  await appendFile(file, `${text === '' || text.endsWith('\n') ? '' : '\n'}${added.join('\n')}\n`);
  return added;
}

export async function ensureExcluded(repoDir: string, entry: string): Promise<void> {
  await ensureAllExcluded(repoDir, [entry]);
}

/** The literal paths the clone's `info/exclude` lists, in file order. */
export async function excludedPaths(repoDir: string): Promise<string[]> {
  const { lines } = await readLines(await excludeFile(repoDir));
  return lines.flatMap((line) => {
    const path = literalOf(line);
    return path === undefined ? [] : [path];
  });
}
