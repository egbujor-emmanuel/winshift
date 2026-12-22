/**
 * Install a patient with no lockfile (`npm install --no-package-lock --ignore-scripts --no-audit --no-fund`) and record
 * what the registry resolved: `npm ls --json --depth=0` goes to `<resolvedDir>/resolved.json` (profile and temp paths
 * redacted). A patient with no
 * dependencies is not installed at all.
 */
import { execFile } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { runnerEnvironment } from '../intake/exec.ts';
import { hasDependencies, unlockedInstallArgs } from '../intake/npm-unlocked.ts';
import { redactProfile } from '../util/redact.ts';
import type { InstallOptions, InstallRunner } from './install.ts';
import { resolveManager } from './manager-binary.ts';

/** Runs a command and returns its standard output, also when the command exits non-zero (`npm ls` does for a warning). */
export type ListRunner = (file: string, args: string[], cwd: string, env: NodeJS.ProcessEnv) => Promise<string>;

export interface EventSink {
  event(kind: string, data?: Record<string, unknown>): unknown;
}

export interface UnlockedOptions extends InstallOptions {
  list?: ListRunner;
  /** Where `resolved.json` goes; nothing is written when unset. */
  resolvedDir?: string;
  log?: EventSink;
  upstream?: string;
}

const LIST_TIMEOUT_MS = 2 * 60_000;

const capture: ListRunner = (file, args, cwd, env) => {
  return new Promise((resolve, reject) => {
    execFile(file, args, { cwd, env, windowsHide: true, timeout: LIST_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024, encoding: 'utf8' }, (error, stdout) => {
      if (stdout !== '') return resolve(stdout);
      reject(new Error(`npm ls printed nothing: ${error?.message ?? 'no output'}`));
    });
  });
};

async function readPackage(repoDir: string): Promise<unknown> {
  let text: string;
  try {
    text = await readFile(join(repoDir, 'package.json'), 'utf8');
  } catch {
    return undefined;
  }
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(`package.json of ${repoDir} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** The listing as JSON text; an output that is not JSON is recorded as an error, so the night does not stop for a record. */
function resolvedText(listing: string): string {
  try {
    return `${JSON.stringify(JSON.parse(listing), null, 2)}\n`;
  } catch {
    return `${JSON.stringify({ error: 'npm ls did not print JSON', output: listing.slice(0, 2000) }, null, 2)}\n`;
  }
}

/** True when it installed; false when the patient has no `package.json` or no dependencies. */
export async function installUnlocked(repoDir: string, run: InstallRunner, options: UnlockedOptions = {}): Promise<boolean> {
  const pkg = await readPackage(repoDir);
  if (pkg === undefined || !hasDependencies(pkg)) return false;
  const { file, prefix } = resolveManager('npm', options);
  const env = runnerEnvironment();
  await run(file, [...prefix, ...unlockedInstallArgs(options.installScripts === true)], repoDir, env);
  const listing = await (options.list ?? capture)(file, [...prefix, 'ls', '--json', '--depth=0'], repoDir, env);
  if (options.resolvedDir !== undefined) {
    await mkdir(options.resolvedDir, { recursive: true });
    await writeFile(join(options.resolvedDir, 'resolved.json'), redactProfile(resolvedText(listing)));
  }
  options.log?.event('install.unlocked', { repo: options.upstream ?? repoDir, reason: 'no package-lock.json, yarn.lock, pnpm-lock.yaml or bun.lock: installed from the registry without a lockfile' });
  return true;
}
