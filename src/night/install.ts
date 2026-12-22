/**
 * Clone or update a patient into `.winshift/patients/<repo>` and install its dependencies from the lockfile through the
 * package manager Intake would use. Every command is `execFile` with an argument array and an absolute path (PATH is
 * never searched), runs without our secrets, and skips the patient's install scripts unless `patients.json` opts in.
 */
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readdir } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { detectPackageManager } from '../intake/detect.ts';
import { runnerEnvironment } from '../intake/exec.ts';
import { berryArguments } from '../intake/yarnrc.ts';
import type { PackageManager } from '../intake/types.ts';
import { git } from '../witness/git.ts';
import { isFullSha } from '../witness/repo-name.ts';
import { resolveManager } from './manager-binary.ts';
import type { Launch, ManagerLookup } from './manager-binary.ts';
import { installUnlocked } from './unlocked-install.ts';
import type { EventSink, ListRunner } from './unlocked-install.ts';
import { GIT_POLICY, INSTALL_POLICY, removeInside, withNetRetry } from './net-retry.ts';
import type { NetRetry } from './net-retry.ts';
import { detectYarn } from './yarn-berry.ts';
import type { YarnSetup } from './yarn-berry.ts';

const INSTALL_TIMEOUT_MS = 20 * 60_000;
/** A big repository on a slow link needs far longer than git's 5 minute default. */
const CLONE_TIMEOUT_MS = 30 * 60_000;

export interface PrepareInput {
  upstream: string;
  /** Pin the patient to this commit; otherwise its default branch as fetched now. */
  sha?: string;
  repoDir: string;
  /** Where to clone from; defaults to `https://github.com/<upstream>.git`. */
  cloneUrl: string;
  /** Run the patient's own install scripts; off unless `patients.json` says `installScripts: true`. */
  installScripts?: boolean;
  /** Where `resolved.json` goes for a patient with no lockfile (`<run>/<repo>/install`). */
  resolvedDir?: string;
  log?: EventSink;
  /** Retry transient network failures of git and of the install; without it a failure is thrown at once. */
  net?: NetRetry;
  /** The git runner; replaced in tests. */
  git?: typeof git;
}

export interface Prepared {
  sha: string;
  packageManager: PackageManager;
  lockfile: string | undefined;
  installed: boolean;
  /** Set for a Yarn 2+ repo: the Witness installs it the same way on Linux. */
  yarn?: YarnSetup;
}

async function updateClone(input: PrepareInput, run: typeof git): Promise<void> {
  const opts = { cwd: input.repoDir };
  await withNetRetry(input.net, GIT_POLICY, { repo: input.upstream, command: 'fetch' }, () => run(['fetch', '--quiet', '--no-tags', 'origin'], { ...opts, timeoutMs: CLONE_TIMEOUT_MS }));
  if (input.sha !== undefined) {
    await run(['checkout', '--quiet', '--detach', input.sha], opts);
    return;
  }
  const head = await run(['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD'], opts).catch(() => '');
  await run(['checkout', '--quiet', '--detach', head === '' ? 'origin/HEAD' : head], opts);
}

async function freshClone(input: PrepareInput, run: typeof git): Promise<void> {
  await mkdir(dirname(input.repoDir), { recursive: true });
  const cleanup = input.net === undefined ? undefined : () => removeInside(input.net?.patientsDir ?? '', input.repoDir);
  const info = { repo: input.upstream, command: 'clone', ...(cleanup === undefined ? {} : { cleanup }) };
  await cleanup?.();
  await withNetRetry(input.net, GIT_POLICY, info, () => run(['clone', '--quiet', input.cloneUrl, input.repoDir], { cwd: dirname(input.repoDir), timeoutMs: CLONE_TIMEOUT_MS }));
  if (input.sha !== undefined) await run(['checkout', '--quiet', '--detach', input.sha], { cwd: input.repoDir });
}

/** A `.git` with no HEAD is what a killed clone leaves behind: remove it and clone again. */
async function hasHead(input: PrepareInput, run: typeof git): Promise<boolean> {
  return run(['rev-parse', '--verify', '--quiet', 'HEAD'], { cwd: input.repoDir }).then(() => true, () => false);
}

async function dropPartialClone(input: PrepareInput): Promise<void> {
  if (input.net === undefined) throw new Error(`${input.repoDir} has a .git without a HEAD (a partial clone); not deleting it without a patients folder to confine the removal to`);
  await removeInside(input.net.patientsDir, input.repoDir);
  input.net.log.event('prepare.partial_clone_removed', { repo: input.upstream });
}

/** Clone when missing, else fetch; leave the clone at the pinned or default-branch commit. Returns that commit. */
export async function cloneOrUpdate(input: PrepareInput): Promise<string> {
  const run = input.git ?? git;
  if (existsSync(join(input.repoDir, '.git')) && (await hasHead(input, run))) await updateClone(input, run);
  else {
    if (existsSync(join(input.repoDir, '.git'))) await dropPartialClone(input);
    await freshClone(input, run);
  }
  const sha = await run(['rev-parse', 'HEAD'], { cwd: input.repoDir });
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
  /** Yarn 2+ and the repo's own `yarnPath` (see `detectYarn`); only meaningful for the `yarn` manager. */
  yarn?: YarnSetup;
  /** The repository, which `yarn.yarnPath` is relative to. */
  repoDir?: string;
}

function launchOf(packageManager: PackageManager, options: InstallOptions): Launch {
  const yarnPath = packageManager === 'yarn' ? options.yarn?.yarnPath : undefined;
  if (yarnPath === undefined) return resolveManager(packageManager, options);
  if (options.repoDir === undefined) throw new Error('a yarnPath needs the repository it is relative to');
  return { file: options.nodePath ?? process.execPath, prefix: [resolve(options.repoDir, yarnPath)] };
}

/** The program and arguments that install `packageManager`'s lockfile; throws when the manager cannot be found. */
export function installCommand(packageManager: PackageManager, options: InstallOptions = {}): { file: string; args: string[] } {
  const { file, prefix } = launchOf(packageManager, options);
  if (packageManager === 'yarn' && options.yarn?.berry === true) return { file, args: [...prefix, ...berryArguments(options.installScripts === true)] };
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
  /** `npm ls`, for the record of what a patient with no lockfile resolved to. */
  list?: ListRunner;
  resolvedDir?: string;
  log?: EventSink;
  upstream?: string;
  /** One more try after 60 s when the install fails on the network. */
  net?: NetRetry;
}

export type Installed = { packageManager: PackageManager; lockfile: string | undefined; installed: boolean; yarn?: YarnSetup };

/** Installs once at the repository root, where the lockfile is. A Yarn 2+ repo is recorded in `yarn` for the Witness. */
export async function installDependencies(repoDir: string, options: InstallDependenciesOptions = {}): Promise<Installed> {
  const { packageManager, lockfile } = detectPackageManager(await readdir(repoDir));
  const base = options.run ?? run;
  const retrying: InstallRunner = (file, args, cwd, env) => withNetRetry(options.net, INSTALL_POLICY, { repo: options.upstream ?? repoDir, command: 'install' }, () => base(file, args, cwd, env));
  if (lockfile === undefined) return { packageManager, lockfile, installed: await installUnlocked(repoDir, retrying, options) };
  const yarn = packageManager === 'yarn' ? await detectYarn(repoDir) : undefined;
  const { file, args } = installCommand(packageManager, { ...options, repoDir, ...(yarn === undefined ? {} : { yarn }) });
  await retrying(file, args, repoDir, runnerEnvironment());
  return { packageManager, lockfile, installed: true, ...(yarn?.berry === true ? { yarn } : {}) };
}

export async function preparePatient(input: PrepareInput): Promise<Prepared> {
  const sha = await cloneOrUpdate(input);
  return { sha, ...(await installDependencies(input.repoDir, { installScripts: input.installScripts === true, upstream: input.upstream, ...(input.net === undefined ? {} : { net: input.net }), ...(input.resolvedDir === undefined ? {} : { resolvedDir: input.resolvedDir }), ...(input.log === undefined ? {} : { log: input.log }) })) };
}
