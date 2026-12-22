/** The checks of `winshift doctor`. Everything the host provides comes in through `DoctorHost`, so a test replaces it. */
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveTirionBinary } from '../fix/binary.ts';
import { DEFAULT_MIN_FREE_GB, freeGb } from '../night/disk-guard.ts';
import { installCommand } from '../night/install.ts';
import { resolveGitBinary } from '../witness/git-binary.ts';
import { loadPatients } from '../night/patients.ts';
import type { Patient } from '../night/patients.ts';
import { createSonarClient } from '../sonar/client.ts';
import type { SonarClient } from '../sonar/client.ts';
import { createGithubClient, tokenFromEnv } from '../witness/github.ts';
import type { GithubClient } from '../witness/github.ts';
import { sonarChecks } from './doctor-sonar.ts';

export type Status = 'ok' | 'MISSING' | 'warn' | 'info';

export interface Check {
  name: string;
  status: Status;
  /** A required check that is not `ok` makes `doctor` exit 1. */
  required: boolean;
  detail: string;
}

export interface DoctorHost {
  env: NodeJS.ProcessEnv;
  platform: NodeJS.Platform;
  nodeVersion: string;
  /** Run a program by file name and arguments (never a shell string); `undefined` stdout means it failed. */
  run(file: string, args: string[]): Promise<{ ok: boolean; stdout: string }>;
  /** Whether a file exists; git and the package managers are looked for in fixed places only. */
  fileExists(path: string): boolean;
  /** Try to create a symbolic link in a temporary directory; returns the problem or `undefined`. */
  symlinkProblem(): Promise<string | undefined>;
  /** Free GB on the drive of the current folder, or `undefined` when it cannot be read. */
  freeGb(): Promise<number | undefined>;
  /** The patients to check SonarQube for; it throws when `patients.json` is invalid. Without it no SonarQube check is made. */
  patients?(): Promise<Patient[]>;
  /** The anonymous SonarQube Cloud client. */
  sonar?: SonarClient;
  /** A GitHub client for the token; used to ask whether a fork has the `SONAR_TOKEN` secret. */
  github?(token: string): GithubClient;
}

const LONG_PATHS_KEY = 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\FileSystem';

/** The real host; `patientsFile` is read when it exists (default `patients.json` in the current folder). */
export function realHost(patientsFile = 'patients.json'): DoctorHost {
  return {
    env: process.env,
    patients: async () => (existsSync(patientsFile) ? loadPatients(patientsFile) : []),
    sonar: createSonarClient({ retryWaitsSeconds: [], timeoutMs: 15_000 }),
    github: (token) => createGithubClient({ token, requestTimeoutMs: 15_000 }),
    platform: process.platform,
    nodeVersion: process.versions.node,
    run: (file, args) => new Promise((resolve) => {
      execFile(file, args, { windowsHide: true, timeout: 15_000, encoding: 'utf8' }, (error, stdout) => resolve({ ok: error === null, stdout: stdout.trim() }));
    }),
    fileExists: existsSync,
    freeGb: () => freeGb(process.cwd()),
    async symlinkProblem() {
      const dir = await mkdtemp(join(tmpdir(), 'winshift-doctor-'));
      try {
        await writeFile(join(dir, 'target'), 'x');
        await symlink(join(dir, 'target'), join(dir, 'link'));
        return undefined;
      } catch (error) {
        return error instanceof Error ? error.message : String(error);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
  };
}

function nodeCheck(host: DoctorHost): Check {
  const major = Number(host.nodeVersion.split('.', 1)[0]);
  const ok = Number.isInteger(major) && major >= 24;
  return { name: 'Node.js', status: ok ? 'ok' : 'MISSING', required: true, detail: ok ? host.nodeVersion : `${host.nodeVersion}: Node 24 or newer is required` };
}

async function gitCheck(host: DoctorHost): Promise<Check> {
  const git = gitPath(host);
  if (typeof git !== 'string') return { name: 'git', status: 'MISSING', required: true, detail: git.message };
  const result = await host.run(git, ['--version']);
  return { name: 'git', status: result.ok ? 'ok' : 'MISSING', required: true, detail: result.ok ? result.stdout : `${git} --version failed` };
}

/** git's absolute path, or why there is none. */
function gitPath(host: DoctorHost): string | Error {
  try {
    return resolveGitBinary(host.env, host.platform, host.fileExists);
  } catch (error) {
    return error instanceof Error ? error : new Error(String(error));
  }
}

function managerCheck(host: DoctorHost, name: 'npm' | 'pnpm' | 'yarn', required: boolean): Check {
  try {
    return { name, status: 'ok', required, detail: installCommand(name, { env: host.env, platform: host.platform, exists: host.fileExists }).file };
  } catch (error) {
    return { name, status: required ? 'MISSING' : 'info', required, detail: error instanceof Error ? error.message : String(error) };
  }
}

async function tirionCheck(host: DoctorHost): Promise<Check> {
  const binary = await resolveTirionBinary(host.env, host.platform);
  return { name: 'Tirion binary', status: binary.ok ? 'ok' : 'MISSING', required: true, detail: binary.ok ? binary.path : binary.detail };
}

function tokenCheck(host: DoctorHost): Check {
  try {
    tokenFromEnv(host.env);
    return { name: 'GITHUB_TOKEN', status: 'ok', required: true, detail: 'set' };
  } catch (error) {
    return { name: 'GITHUB_TOKEN', status: 'MISSING', required: true, detail: error instanceof Error ? error.message : String(error) };
  }
}

/** `LongPathsEnabled` through `reg.exe` by absolute path. */
async function longPathsCheck(host: DoctorHost): Promise<Check> {
  const name = 'Windows long paths';
  if (host.platform !== 'win32') return { name, status: 'info', required: false, detail: 'not Windows' };
  const reg = join(host.env.SystemRoot ?? host.env.windir ?? 'C:\\Windows', 'System32', 'reg.exe');
  const result = await host.run(reg, ['query', LONG_PATHS_KEY, '/v', 'LongPathsEnabled']);
  const value = /LongPathsEnabled\s+REG_DWORD\s+0x([0-9a-f]+)/i.exec(result.stdout)?.[1];
  if (!result.ok || value === undefined) return { name, status: 'warn', required: false, detail: 'could not read LongPathsEnabled' };
  return Number.parseInt(value, 16) === 1 ? { name, status: 'ok', required: false, detail: 'enabled' } : { name, status: 'warn', required: false, detail: 'disabled: deep node_modules paths can fail' };
}

async function symlinkCheck(host: DoctorHost): Promise<Check> {
  const problem = await host.symlinkProblem();
  return problem === undefined ? { name: 'Symlink privilege', status: 'ok', required: false, detail: 'a symbolic link can be created' } : { name: 'Symlink privilege', status: 'warn', required: false, detail: `cannot create a symbolic link: ${problem.slice(0, 120)}` };
}

/** Free space of the drive the night runs on: warn below 10 GB, fail below 3 GB (the default `WINSHIFT_MIN_FREE_GB`). */
async function diskCheck(host: DoctorHost): Promise<Check> {
  const name = 'Free disk';
  const free = await host.freeGb();
  if (free === undefined) return { name, status: 'warn', required: false, detail: 'could not read the free space' };
  const detail = `${Math.round(free * 10) / 10} GB free`;
  if (free < DEFAULT_MIN_FREE_GB) return { name, status: 'MISSING', required: true, detail: `${detail}: at least ${DEFAULT_MIN_FREE_GB} GB is needed` };
  return free < 10 ? { name, status: 'warn', required: false, detail: `${detail}: a large patient may not fit` } : { name, status: 'ok', required: true, detail };
}

async function autocrlfCheck(host: DoctorHost): Promise<Check> {
  const git = gitPath(host);
  const result = typeof git === 'string' ? await host.run(git, ['config', 'core.autocrlf']) : { ok: false, stdout: '' };
  return { name: 'git core.autocrlf', status: 'info', required: false, detail: result.ok && result.stdout !== '' ? result.stdout : 'unset' };
}

export async function runChecks(host: DoctorHost): Promise<Check[]> {
  return [
    nodeCheck(host),
    await gitCheck(host),
    managerCheck(host, 'npm', true),
    managerCheck(host, 'pnpm', false),
    managerCheck(host, 'yarn', false),
    await tirionCheck(host),
    tokenCheck(host),
    await longPathsCheck(host),
    await symlinkCheck(host),
    await diskCheck(host),
    await autocrlfCheck(host),
    ...(await sonarChecks(host)),
  ];
}
