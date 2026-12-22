/**
 * Build the command that runs a project's tests with a machine-readable reporter.
 *
 * No shell and no `npx` or `.cmd` shim: the runner's `bin` entry is resolved
 * from `node_modules/<runner>/package.json` and run as
 * `process.execPath <bin.js> <args>`, which avoids the Windows `.cmd` quoting
 * problems WinShift exists to fix.
 */
import { readFile, stat } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Detected } from './detect.ts';
import { assertPackageDir } from './package-dir.ts';
import type { RunnerKind } from './types.ts';

export interface CommandOptions {
  /** Kill the runner after this many milliseconds. */
  timeoutMs: number;
  /** Stop and kill the runner when stdout or stderr passes this many characters. */
  maxOutputBytes: number;
  /** Run only these test files (project-relative); they go on the runner's command line. */
  files?: readonly string[];
  /** Monorepo: the package under test, relative to the repository (see `package-dir.ts`). `files` are relative to it. */
  packageDir?: string;
}

export type ReportSource =
  | { kind: 'file'; format: 'json'; path: string }
  | { kind: 'stdout'; format: 'tap' };

/** A second, richer report some runners can write next to `report`. */
export interface EvidenceSource {
  format: 'vitest-evidence';
  path: string;
}

/** The evidence reporter's file URL, which Vitest loads from outside our package. */
export const VITEST_REPORTER_URL = pathToFileURL(join(import.meta.dirname, 'reporters', 'vitest-evidence.mjs')).href;

/** The environment variable that tells the evidence reporter where to write. */
export const VITEST_OUT_VARIABLE = 'WINSHIFT_VITEST_OUT';

export interface RunnerCommand {
  runner: RunnerKind;
  file: string;
  args: string[];
  cwd: string;
  /** Extra environment for the child, added after the sanitised base environment. */
  env?: Record<string, string>;
  report: ReportSource;
  /** Optional richer report; when it cannot be read, `report` is the fallback. */
  evidence?: EvidenceSource;
  timeoutMs: number;
  maxOutputBytes: number;
}

export type CommandFailure = 'runner-not-installed' | 'invalid-runner-package' | 'runner-not-supported';

export type CommandResult = { ok: true; command: RunnerCommand } | { ok: false; reason: CommandFailure; detail: string };

/** The options of a run of the whole suite: a missing `files` means that; an empty `files` is refused by `validateOptions`. */
export function wholeSuite(options: CommandOptions): CommandOptions {
  const copy = { ...options };
  delete copy.files;
  return copy;
}

export function validateOptions(options: CommandOptions): void {
  for (const key of ['timeoutMs', 'maxOutputBytes'] as const) {
    const value: unknown = options?.[key];
    if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
      throw new TypeError(`intake option '${key}' must be a positive integer, got ${String(value)}`);
    }
  }
  validateFiles(options.files);
  if (options.packageDir !== undefined) assertPackageDir(options.packageDir, "intake option 'packageDir'");
}

/** A file name goes on a command line: it must be a plain relative path, never an option or a path that leaves the project. */
function validateFiles(files: unknown): void {
  if (files === undefined) return;
  if (!Array.isArray(files) || files.length === 0) throw new TypeError("intake option 'files' must be a non-empty array");
  for (const file of files) {
    if (typeof file !== 'string' || file === '' || file.startsWith('-') || isAbsolute(file) || file.split(/[\\/]/).includes('..') || file.includes('\0')) {
      throw new TypeError(`intake option 'files' holds an unusable path: ${JSON.stringify(file)}`);
    }
  }
}

async function readJson(path: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch {
    return undefined;
  }
}

function binRelative(pkg: unknown, runner: string): string | undefined {
  if (typeof pkg !== 'object' || pkg === null) return undefined;
  const bin = (pkg as { bin?: unknown }).bin;
  if (typeof bin === 'string') return bin;
  if (typeof bin !== 'object' || bin === null) return undefined;
  const entries = bin as Record<string, unknown>;
  const named = entries[runner];
  if (typeof named === 'string') return named;
  const values = Object.values(entries).filter((value): value is string => typeof value === 'string');
  return values.length === 1 ? values[0] : undefined;
}

function isInside(parent: string, child: string): boolean {
  const path = relative(parent, child);
  return path !== '' && !path.startsWith('..') && !isAbsolute(path);
}

/** Look for `node_modules/<runner>` in the project and then in each parent directory, as Node does. */
async function findPackageDir(projectDir: string, runner: string): Promise<string | undefined> {
  let dir = resolve(projectDir);
  for (;;) {
    const candidate = join(dir, 'node_modules', runner);
    try {
      if ((await stat(join(candidate, 'package.json'))).isFile()) return candidate;
    } catch {
      // not here, try the parent
    }
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

type BinResult = { ok: true; path: string } | { ok: false; reason: CommandFailure; detail: string };

export async function resolveRunnerBin(projectDir: string, runner: string): Promise<BinResult> {
  const packageDir = await findPackageDir(projectDir, runner);
  if (packageDir === undefined) {
    return { ok: false, reason: 'runner-not-installed', detail: `node_modules/${runner} not found from ${projectDir}; install dependencies first` };
  }
  const bin = binRelative(await readJson(join(packageDir, 'package.json')), runner);
  if (bin === undefined) {
    return { ok: false, reason: 'invalid-runner-package', detail: `${join(packageDir, 'package.json')} has no usable "bin" entry` };
  }
  const path = resolve(packageDir, bin);
  if (!isInside(packageDir, path)) {
    return { ok: false, reason: 'invalid-runner-package', detail: `"bin" of ${runner} points outside its package: ${bin}` };
  }
  try {
    await stat(path);
  } catch {
    return { ok: false, reason: 'invalid-runner-package', detail: `"bin" of ${runner} does not exist: ${path}` };
  }
  return { ok: true, path };
}

function make(
  runner: RunnerKind,
  projectDir: string,
  args: string[],
  report: ReportSource,
  options: CommandOptions,
  extra: Pick<RunnerCommand, 'env' | 'evidence'> = {},
): CommandResult {
  const { timeoutMs, maxOutputBytes } = options;
  return { ok: true, command: { runner, file: process.execPath, args, cwd: resolve(projectDir), report, timeoutMs, maxOutputBytes, ...extra } };
}

function vitestCommand(binPath: string, projectDir: string, runDir: string, outputFile: string, options: CommandOptions): CommandResult {
  const evidencePath = resolve(runDir, 'vitest-evidence.json');
  const args = [binPath, 'run', `--reporter=${VITEST_REPORTER_URL}`, '--reporter=json', `--outputFile=${outputFile}`];
  const extra = { env: { [VITEST_OUT_VARIABLE]: evidencePath }, evidence: { format: 'vitest-evidence' as const, path: evidencePath } };
  return make('vitest', projectDir, args, { kind: 'file', format: 'json', path: outputFile }, options, extra);
}

export async function buildCommand(
  detected: Pick<Detected, 'runner' | 'testPaths'>,
  projectDir: string,
  runDir: string,
  options: CommandOptions,
): Promise<CommandResult> {
  const built = await buildBase(detected, projectDir, runDir, options);
  if (!built.ok || options.files === undefined || built.command.runner === 'node-test') return built;
  return { ok: true, command: { ...built.command, args: [...built.command.args, ...options.files] } };
}

async function buildBase(
  detected: Pick<Detected, 'runner' | 'testPaths'>,
  projectDir: string,
  runDir: string,
  options: CommandOptions,
): Promise<CommandResult> {
  validateOptions(options);
  const { runner } = detected;
  if (runner === 'node-test') {
    const args = ['--test', '--test-reporter=tap', ...(options.files ?? detected.testPaths)];
    return make(runner, projectDir, args, { kind: 'stdout', format: 'tap' }, options);
  }
  const bin = await resolveRunnerBin(projectDir, runner);
  if (!bin.ok) return bin;
  if (runner === 'ava') return make(runner, projectDir, [bin.path, '--tap'], { kind: 'stdout', format: 'tap' }, options);
  const outputFile = resolve(runDir, 'reporter.json');
  if (runner === 'mocha') {
    // Mocha splits --reporter-option on commas, so a comma in the path would silently cut it.
    if (outputFile.includes(',')) {
      return { ok: false, reason: 'runner-not-supported', detail: `mocha's --reporter-option cannot carry a path with a comma: ${outputFile}` };
    }
    const args = [bin.path, '--reporter', 'json', '--reporter-option', `output=${outputFile}`];
    return make(runner, projectDir, args, { kind: 'file', format: 'json', path: outputFile }, options);
  }
  if (runner === 'vitest') return vitestCommand(bin.path, projectDir, runDir, outputFile, options);
  const args = [bin.path, '--json', `--outputFile=${outputFile}`];
  return make(runner, projectDir, args, { kind: 'file', format: 'json', path: outputFile }, options);
}
