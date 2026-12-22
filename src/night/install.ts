/**
 * Clone or update a patient into `.winshift/patients/<repo>` and install its dependencies from the lockfile through the
 * package manager Intake would use. Every command is `execFile` with an argument array and an absolute path (PATH is
 * never searched), runs without our secrets, and skips the patient's install scripts unless `patients.json` opts in.
 */
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { detectPackageManager } from '../intake/detect.ts';
import { runnerEnvironment } from '../intake/exec.ts';
import type { PackageManager } from '../intake/types.ts';
import { git } from '../witness/git.ts';
import { isFullSha } from '../witness/repo-name.ts';
import { resolveManager } from './manager-binary.ts';
import type { ManagerLookup } from './manager-binary.ts';

const INSTALL_TIMEOUT_MS = 20 * 60_000;

export interface PrepareInput {
  upstream: string;
  /** Pin the patient to this commit; otherwise its default branch as fetched now. */
  sha?: string;
  repoDir: string;
  /** Where to clone from; defaults to `https://github.com/<upstream>.git`. */
  cloneUrl: string;
  /** Run the patient's own install scripts; off unless `patients.json` says `installScripts: true`. */
  installScripts?: boolean;
}

export interface Prepared {
  sha: string;
  packageManager: PackageManager;
  lockfile: string | undefined;
  installed: boolean;
}

async function updateClone(input: PrepareInput): Promise<void> {
  const opts = { cwd: input.repoDir };
  await git(['fetch', '--quiet', '--no-tags', 'origin'], opts);
  if (input.sha !== undefined) {
    await git(['checkout', '--quiet', '--detach', input.sha], opts);
    return;
  }
  const head = await git(['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD'], opts).catch(() => '');
  await git(['checkout', '--quiet', '--detach', head === '' ? 'origin/HEAD' : head], opts);
}

/** Clone when missing, else fetch; leave the clone at the pinned or default-branch commit. Returns that commit. */
export async function cloneOrUpdate(input: PrepareInput): Promise<string> {
  if (existsSync(join(input.repoDir, '.git'))) {
    await updateClone(input);
  } else {
    await mkdir(dirname(input.repoDir), { recursive: true });
    await git(['clone', '--quiet', input.cloneUrl, input.repoDir], { cwd: dirname(input.repoDir) });
    if (input.sha !== undefined) await git(['checkout', '--quiet', '--detach', input.sha], { cwd: input.repoDir });
  }
  const sha = await git(['rev-parse', 'HEAD'], { cwd: input.repoDir });
  if (!isFullSha(sha)) throw new Error(`git printed ${JSON.stringify(sha)} for HEAD: expected a full commit SHA`);
  if (input.sha !== undefined && sha !== input.sha) throw new Error(`the clone is at ${sha}, not the pinned ${input.sha}`);
  return sha;
}

const ARGS: Record<PackageManager, readonly string[]> = {
  npm: ['ci'],
  pnpm: ['install', '--frozen-lockfile'],
  yarn: ['install', '--frozen-lockfile'],
  bun: ['install', '--frozen-lockfile'],
};

export interface InstallOptions extends ManagerLookup {
  installScripts?: boolean;
}

/** The program and arguments that install `packageManager`'s lockfile; throws when the manager cannot be found. */
export function installCommand(packageManager: PackageManager, options: InstallOptions = {}): { file: string; args: string[] } {
  const { file, prefix } = resolveManager(packageManager, options);
  const scripts = options.installScripts === true ? [] : ['--ignore-scripts'];
  return { file, args: [...prefix, ...ARGS[packageManager], ...scripts] };
}

/** Runs an install command; replaced in tests. */
export type InstallRunner = (file: string, args: string[], cwd: string, env: NodeJS.ProcessEnv) => Promise<void>;

const run: InstallRunner = (file, args, cwd, env) => {
  return new Promise((resolve, reject) => {
    execFile(file, args, { cwd, env, windowsHide: true, timeout: INSTALL_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024, encoding: 'utf8' }, (error, _stdout, stderr) => {
      if (error === null) return resolve();
      reject(new Error(`${args[0] ?? 'install'} failed: ${(stderr || error.message).trim().slice(-500)}`));
    });
  });
};

export interface InstallDependenciesOptions extends InstallOptions {
  run?: InstallRunner;
}

export async function installDependencies(repoDir: string, options: InstallDependenciesOptions = {}): Promise<{ packageManager: PackageManager; lockfile: string | undefined; installed: boolean }> {
  const { packageManager, lockfile } = detectPackageManager(await readdir(repoDir));
  if (lockfile === undefined) return { packageManager, lockfile, installed: false };
  const { file, args } = installCommand(packageManager, options);
  await (options.run ?? run)(file, args, repoDir, runnerEnvironment());
  return { packageManager, lockfile, installed: true };
}

export async function preparePatient(input: PrepareInput): Promise<Prepared> {
  const sha = await cloneOrUpdate(input);
  return { sha, ...(await installDependencies(input.repoDir, { installScripts: input.installScripts === true })) };
}
