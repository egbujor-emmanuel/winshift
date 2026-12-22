/**
 * The two settings of a repository's `.yarnrc.yml` that WinShift needs, read with a plain line split (no YAML
 * dependency): `yarnPath` (the checked-in Yarn release) and `nodeLinker`. Only top-level `key: value` lines count.
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

export interface Yarnrc {
  yarnPath?: string;
  nodeLinker?: string;
}

const MAX_BYTES = 256 * 1024;

/** The text before the first `#` that follows whitespace: one linear pass, so a long run of spaces costs nothing extra. */
function stripComment(raw: string): string {
  for (let at = raw.indexOf('#', 1); at !== -1; at = raw.indexOf('#', at + 1)) {
    if (/\s/.test(raw.charAt(at - 1))) return raw.slice(0, at);
  }
  return raw;
}

function unquote(raw: string): string {
  const value = stripComment(raw).trim();
  const quote = value[0];
  if ((quote === '"' || quote === "'") && value.length >= 2 && value.endsWith(quote)) return value.slice(1, -1);
  return value;
}

export function parseYarnrc(text: string): Yarnrc {
  const found: Yarnrc = {};
  for (const line of text.slice(0, MAX_BYTES).split(/\r?\n/)) {
    const colon = line.indexOf(':');
    if (colon <= 0 || /^\s/.test(line)) continue;
    const key = line.slice(0, colon).trim();
    const value = unquote(line.slice(colon + 1));
    if (value === '') continue;
    if (key === 'yarnPath') found.yarnPath = value;
    else if (key === 'nodeLinker') found.nodeLinker = value;
  }
  return found;
}

/** The settings of `<repoDir>/.yarnrc.yml`; empty when the file is missing or unreadable. */
export async function readYarnrc(repoDir: string): Promise<Yarnrc> {
  try {
    return parseYarnrc(await readFile(join(repoDir, '.yarnrc.yml'), 'utf8'));
  } catch {
    return {};
  }
}

/** Yarn 2+: `install --immutable`, and no build scripts unless the patient opts in. (Yarn 1 uses `--frozen-lockfile --ignore-scripts`.) */
export function berryArguments(installScripts: boolean): string[] {
  return ['install', '--immutable', ...(installScripts ? [] : ['--mode=skip-build'])];
}

/** The major version of a `packageManager` field such as `yarn@4.18.1+sha512.abc`; `undefined` for another manager. */
export function yarnMajor(packageManager: unknown): number | undefined {
  if (typeof packageManager !== 'string') return undefined;
  const match = /^yarn@(\d+)\./.exec(packageManager);
  return match === null ? undefined : Number(match[1]);
}

/** Yarn 2+ (berry): `packageManager` says `yarn@2` or later, or the repo carries its own `yarnPath`. */
export async function readBerry(repoDir: string): Promise<{ berry: boolean; rc: Yarnrc }> {
  const rc = await readYarnrc(repoDir);
  let major: number | undefined;
  try {
    major = yarnMajor((JSON.parse(await readFile(join(repoDir, 'package.json'), 'utf8')) as { packageManager?: unknown }).packageManager);
  } catch {
    major = undefined;
  }
  return { berry: (major !== undefined && major >= 2) || rc.yarnPath !== undefined, rc };
}
