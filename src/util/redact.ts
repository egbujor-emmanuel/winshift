/**
 * Keep the user's profile name out of everything WinShift writes (events, logs, reports, PR bodies).
 *
 * `<TMP>` replaces the temp directory and `<HOME>` replaces the profile directory, each in every spelling it can
 * take in text: long form, 8.3 short form (`USERNA~1`), either separator, doubled backslashes (JSON), and URL
 * encoding (`%20`, `%7E`, `%5C`). The bare profile folder name, long or short, becomes `<HOME>` too. The temp
 * directory goes first because it usually lives inside the profile. The function is deterministic and only
 * rewrites text: it never changes counts, ids or outcomes.
 */
import { realpathSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { posix, win32 } from 'node:path';

export type Redactor = (text: string) => string;

export interface RedactorOptions {
  /** The profile directory; `os.homedir()` by default. */
  home?: string;
  /** The temp directory; `os.tmpdir()` by default. */
  tmp?: string;
  /** Resolves a path to its long form; throws when it does not exist. `fs.realpathSync.native` by default. */
  realpath?: (path: string) => string;
}

const SEPARATOR = String.raw`(?:\\{1,4}|/|%5[Cc]|%2[Ff])`;
const SHORT_SUFFIXES = [1, 2, 3, 4];
const COMMON_NAMES = new Set(['root', 'home', 'user', 'users', 'runner', 'admin', 'administrator', 'default', 'public', 'temp', 'tmp']);

function pathApi(path: string): typeof win32 {
  return /^[A-Za-z]:|^\\\\/.test(path) ? win32 : posix;
}

function slashed(path: string): string {
  return path.replace(/[\\/]+/g, '/').toLowerCase();
}

function escapeChar(char: string): string {
  if (char === ' ') return '(?: |%20)';
  if (char === '~') return '(?:~|%7[Ee])';
  if (char === ':') return '(?::|%3[Aa])';
  return char.replace(/[.*+?^${}()|[\]\\/]/g, String.raw`\$&`);
}

function segmentPattern(segment: string): string {
  return [...segment].map(escapeChar).join('');
}

function boundedPattern(core: string): RegExp {
  return new RegExp(`(?<![A-Za-z0-9_])${core}(?![A-Za-z0-9_])`, 'gi');
}

function pathRegex(path: string): RegExp | undefined {
  const segments = path.split(/[\\/]+/).filter((segment) => segment !== '');
  if (segments.length === 0) return undefined;
  const lead = /^[\\/]/.test(path) ? SEPARATOR : '';
  return boundedPattern(`${lead}${segments.map(segmentPattern).join(`${SEPARATOR}+`)}`);
}

function nameRegex(name: string): RegExp {
  return boundedPattern(segmentPattern(name));
}

function resolveLong(path: string, realpath: (path: string) => string): string | undefined {
  try {
    return realpath(path);
  } catch {
    return undefined;
  }
}

/** The 8.3 names a folder called `name` could have: six legal characters, upper case, `~1` and on. */
function shortNameGuesses(name: string): string[] {
  const legal = name.replace(/[^A-Za-z0-9_$%'@!#&(){}^`-]/g, '').slice(0, 6).toUpperCase();
  return legal === '' ? [] : SHORT_SUFFIXES.map((n) => `${legal}~${n}`);
}

interface Forms {
  /** The long form first, then every other spelling of the folder. */
  paths: string[];
  /** The folder's own name in each spelling. */
  names: string[];
}

function homeForms(home: string, realpath: (path: string) => string): Forms {
  const api = pathApi(home);
  const long = resolveLong(home, realpath) ?? home;
  const paths = new Set([long, home]);
  const names = new Set([api.basename(long), api.basename(home)]);
  for (const short of shortNameGuesses(api.basename(long))) {
    const candidate = api.join(api.dirname(long), short);
    const resolved = resolveLong(candidate, realpath);
    if (resolved !== undefined && slashed(resolved) === slashed(long)) {
      paths.add(candidate);
      names.add(short);
    }
  }
  return { paths: [...paths], names: [...names] };
}

function tmpForms(tmp: string, home: Forms, realpath: (path: string) => string): string[] {
  const paths = new Set([tmp]);
  const real = resolveLong(tmp, realpath);
  if (real !== undefined) paths.add(real);
  const [long = ''] = home.paths;
  for (const known of [...paths]) {
    if (long === '' || !slashed(known).startsWith(`${slashed(long)}/`)) continue;
    const rest = known.slice(long.length);
    for (const form of home.paths) paths.add(`${form}${rest}`);
  }
  return [...paths];
}

function byLengthDesc(paths: string[]): string[] {
  return [...paths].sort((a, b) => b.length - a.length);
}

function bareNames(names: string[]): string[] {
  return names.filter((name) => name.length >= 4 && !COMMON_NAMES.has(name.toLowerCase()));
}

function buildSteps(options: RedactorOptions): Array<[RegExp, string]> {
  const realpath = options.realpath ?? ((path: string) => realpathSync.native(path));
  const home = homeForms(options.home ?? homedir(), realpath);
  const steps: Array<[RegExp, string]> = [];
  const add = (paths: string[], marker: string, asName = false): void => {
    for (const path of paths) {
      const regex = asName ? nameRegex(path) : pathRegex(path);
      if (regex !== undefined) steps.push([regex, marker]);
    }
  };
  add(byLengthDesc(tmpForms(options.tmp ?? tmpdir(), home, realpath)), '<TMP>');
  add(byLengthDesc(home.paths), '<HOME>');
  add(byLengthDesc(bareNames(home.names)), '<HOME>', true);
  return steps;
}

/** Build a function that replaces the temp and profile directories (and the profile name) in a text. */
export function createRedactor(options: RedactorOptions = {}): Redactor {
  const steps = buildSteps(options);
  return (text) => steps.reduce((current, [regex, marker]) => current.replace(regex, marker), text);
}

/** Build a function that tells whether a text still holds any spelling of the profile or temp directory. */
export function createLeakDetector(options: RedactorOptions = {}): (text: string) => boolean {
  const steps = buildSteps(options);
  return (text) => steps.some(([regex]) => new RegExp(regex.source, regex.flags.replace('g', '')).test(text));
}

let shared: Redactor | undefined;

/** Redact with this machine's profile and temp directories. */
export function redactProfile(text: string): string {
  shared ??= createRedactor();
  return shared(text);
}

const MAX_DEPTH = 32;

/** Copy `value` with the redactor applied to every string value (arrays and plain objects are walked). */
export function redactDeep<T>(value: T, redactor: Redactor = redactProfile, depth = 0): T {
  if (typeof value === 'string') return redactor(value) as T;
  if (depth > MAX_DEPTH || typeof value !== 'object' || value === null) return value;
  if (Array.isArray(value)) return value.map((item) => redactDeep(item, redactor, depth + 1)) as T;
  const proto: unknown = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return value;
  const out: Record<string, unknown> = {};
  for (const [name, item] of Object.entries(value)) out[name] = redactDeep(item, redactor, depth + 1);
  return out as T;
}
