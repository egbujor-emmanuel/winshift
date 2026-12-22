/**
 * Detect how a JavaScript or TypeScript project runs its tests.
 *
 * Package manager: from the lockfile. Test runner: from `scripts.test`
 * (following `npm run <script>` up to three levels), skipping linters and other
 * commands in a chain such as `xo && ava`. The `dependencies` only say whether
 * the runner is declared. Anything else is a typed "unsupported" result,
 * never a guess.
 */
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { PackageManager, RunnerKind } from './types.ts';

export type UnsupportedReason =
  | 'no-package-json'
  | 'invalid-package-json'
  | 'no-test-script'
  | 'no-runner-found'
  | 'multiple-runners';

export interface Unsupported {
  supported: false;
  reason: UnsupportedReason;
  detail: string;
}

export interface Detected {
  supported: true;
  packageManager: PackageManager;
  /** The lockfile that decided the package manager; undefined when there is none (npm). */
  lockfile: string | undefined;
  runner: RunnerKind;
  /** The runner is listed in dependencies, devDependencies or optionalDependencies (always true for node --test). */
  declared: boolean;
  /** `node --test` only: the paths and globs that followed `--test` in the script. */
  testPaths: string[];
}

export type Detection = Detected | Unsupported;

/** Lockfiles in priority order (the order of the PRD's table). */
export const LOCKFILES: readonly (readonly [string, PackageManager])[] = [
  ['package-lock.json', 'npm'],
  ['pnpm-lock.yaml', 'pnpm'],
  ['yarn.lock', 'yarn'],
  ['bun.lock', 'bun'],
  ['bun.lockb', 'bun'],
];

const RUNNER_NAMES: Record<string, RunnerKind> = { vitest: 'vitest', jest: 'jest', mocha: 'mocha', ava: 'ava' };
const PACKAGE_MANAGERS = new Set(['npm', 'pnpm', 'yarn', 'bun']);
const MAX_SCRIPT_DEPTH = 3;
const MAX_SCRIPT_CHARS = 10_000;

export function detectPackageManager(files: readonly string[]): { packageManager: PackageManager; lockfile: string | undefined } {
  for (const [lockfile, packageManager] of LOCKFILES) {
    if (files.includes(lockfile)) return { packageManager, lockfile };
  }
  return { packageManager: 'npm', lockfile: undefined };
}

interface Hit {
  runner: RunnerKind;
  testPaths: string[];
}

/** `./node_modules/.bin/ava.cmd` -> `ava`. */
function commandName(token: string): string {
  const slash = Math.max(token.lastIndexOf('/'), token.lastIndexOf('\\'));
  let name = token.slice(slash + 1);
  for (const extension of ['.cmd', '.exe', '.js', '.mjs', '.cjs']) {
    if (name.endsWith(extension)) name = name.slice(0, -extension.length);
  }
  return name;
}

function nodeTestHit(tokens: string[], nodeAt: number): Hit | undefined {
  const flag = tokens.indexOf('--test', nodeAt + 1);
  if (flag === -1) return undefined;
  const testPaths: string[] = [];
  for (const token of tokens.slice(flag + 1)) {
    if (token.startsWith('-')) break;
    testPaths.push(token.replaceAll('"', '').replaceAll("'", ''));
  }
  return { runner: 'node-test', testPaths };
}

/** The runner a single command (no `&&`, `;`, `|`) starts, looking through wrappers such as `c8`, `npx` or `cross-env`. */
function runnerOfSegment(tokens: string[]): Hit | undefined {
  for (let i = 0; i < tokens.length; i++) {
    const name = commandName(tokens[i]);
    const runner = RUNNER_NAMES[name];
    if (runner !== undefined) return { runner, testPaths: [] };
    if (name === 'node') return nodeTestHit(tokens, i);
  }
  return undefined;
}

/** The script a package-manager command runs: `npm run x`, `pnpm run x`, `yarn x`, `npm test`. */
function referencedScript(tokens: string[]): string | undefined {
  if (tokens.length < 2 || !PACKAGE_MANAGERS.has(commandName(tokens[0]))) return undefined;
  if (tokens[1] === 'test' || tokens[1] === 't' || tokens[1] === 'tst') return 'test';
  const direct = tokens[0] === 'yarn' || tokens[0] === 'bun';
  if (tokens[1] === 'run' || tokens[1] === 'run-script') return tokens[2];
  return direct && !tokens[1].startsWith('-') ? tokens[1] : undefined;
}

function segmentsOf(script: string): string[][] {
  return script
    .slice(0, MAX_SCRIPT_CHARS)
    .split(/&&|\|\||[;|&]/)
    .map((segment) => segment.split(/\s+/).filter((token) => token !== ''))
    .filter((tokens) => tokens.length > 0);
}

function collectHits(scripts: Record<string, unknown>, name: string, depth: number, seen: Set<string>): Hit[] {
  const script = scripts[name];
  if (typeof script !== 'string' || seen.has(name) || depth > MAX_SCRIPT_DEPTH) return [];
  seen.add(name);
  const hits: Hit[] = [];
  for (const tokens of segmentsOf(script)) {
    const direct = runnerOfSegment(tokens);
    const referenced = referencedScript(tokens);
    if (referenced !== undefined && typeof scripts[referenced] === 'string') {
      hits.push(...collectHits(scripts, referenced, depth + 1, seen));
    } else if (direct !== undefined) hits.push(direct);
  }
  return hits;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function declaresDependency(pkg: Record<string, unknown>, name: string): boolean {
  return ['dependencies', 'devDependencies', 'optionalDependencies'].some((field) => isObject(pkg[field]) && name in pkg[field]);
}

/** Detect the runner from a parsed `package.json`. `lockfiles` are the lockfile names present in the project. */
export function detectFromPackage(pkg: unknown, lockfiles: readonly string[] = []): Detection {
  if (!isObject(pkg)) return { supported: false, reason: 'invalid-package-json', detail: 'package.json is not a JSON object' };
  const scripts = isObject(pkg.scripts) ? pkg.scripts : {};
  if (typeof scripts.test !== 'string' || scripts.test.trim() === '') {
    return { supported: false, reason: 'no-test-script', detail: 'package.json has no scripts.test' };
  }
  const hits = collectHits(scripts, 'test', 0, new Set());
  const kinds = [...new Set(hits.map((hit) => hit.runner))];
  if (kinds.length === 0) {
    const placeholder = scripts.test.includes('no test specified');
    return {
      supported: false,
      reason: placeholder ? 'no-test-script' : 'no-runner-found',
      detail: `scripts.test is ${JSON.stringify(scripts.test)}: no vitest, jest, mocha, ava or node --test in it`,
    };
  }
  if (kinds.length > 1) {
    return { supported: false, reason: 'multiple-runners', detail: `scripts.test runs ${kinds.join(', ')}; pick one` };
  }
  const hit = hits[0];
  const manager = detectPackageManager(lockfiles);
  return {
    supported: true,
    ...manager,
    runner: hit.runner,
    declared: hit.runner === 'node-test' || declaresDependency(pkg, hit.runner),
    testPaths: hit.testPaths,
  };
}

async function exists(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

/** `lockfileDir` is where the lockfile lives when that is not the project itself (a monorepo package). */
export async function detectProject(projectDir: string, lockfileDir = projectDir): Promise<Detection> {
  let text: string;
  try {
    text = await readFile(join(projectDir, 'package.json'), 'utf8');
  } catch {
    return { supported: false, reason: 'no-package-json', detail: `no package.json in ${projectDir}` };
  }
  let pkg: unknown;
  try {
    pkg = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    return { supported: false, reason: 'invalid-package-json', detail: `package.json is not valid JSON: ${why}` };
  }
  const present: string[] = [];
  for (const [lockfile] of LOCKFILES) if (await exists(join(lockfileDir, lockfile))) present.push(lockfile);
  return detectFromPackage(pkg, present);
}
