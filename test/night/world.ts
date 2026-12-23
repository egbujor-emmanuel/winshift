/** Shared by the night tests: a tiny patient (a bare git repository), a bare fork, the fake GitHub server and a stubbed clock. */
import { execFile } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import type { NightDeps } from '../../src/night/night.ts';
import { git } from '../../src/witness/git.ts';
import { fakeTirion } from '../fix/fake.ts';
import type { FakeStep, FakeTirion } from '../fix/fake.ts';
import { commitFile } from '../witness/repo.ts';
import { startWatchdog } from './diagnose.ts';
import { startFakeGithub } from '../witness/server.ts';
import type { FakeGithub } from '../witness/server.ts';
import { buildZip } from '../witness/zip-builder.ts';

export const LINUX = { status: 'completed', runner: 'node-test', totals: { total: 1, passed: 1, failed: 0, skipped: 0 }, failures: [] };
export const TEST_FILE = "import assert from 'node:assert/strict';\nimport test from 'node:test';\nimport { join } from '../src/join.js';\n\ntest('joins with a slash', () => {\n  assert.equal(join('a', 'b'), 'a/b');\n});\n";
/** A night test that is still running after this long prints its last events and the Tirion calls (the tests' own limits are longer). */
const WATCHDOG_MS = 150_000;
export const FIXED_JOIN = "export const join = (...parts) => parts.join('/');\n";

export async function patientRepo(root: string): Promise<string> {
  const source = join(root, 'source');
  await mkdir(source);
  await git(['init', '-q'], { cwd: source });
  await commitFile(source, 'package.json', '{"name":"tiny","version":"1.0.0","type":"module","scripts":{"test":"node --test"}}\n');
  await commitFile(source, 'src/join.js', "export const join = (...parts) => parts.join('\\\\');\n");
  await commitFile(source, 'test/join.test.js', TEST_FILE);
  const upstream = join(root, 'upstream.git');
  await git(['clone', '-q', '--bare', source, upstream], { cwd: root });
  return upstream;
}

/**
 * Gives every witness branch the night pushed to the fork its own fake run (the run of a commit the fork holds carries
 * that commit). Ordering by commit date is not enough: the commit dates have a resolution of one second, and a fast
 * runner puts the patient's witness commit and the fix's in the same second. One git call at a time.
 */
export function followWitnessHead(fork: string, fake: FakeGithub): () => void {
  let polling = true;
  void (async () => {
    while (polling) {
      const heads = await git(['for-each-ref', '--format=%(objectname)', 'refs/heads/winshift/witness'], { cwd: fork }).catch(() => '');
      for (const head of heads.split(/\r?\n/)) {
        if (head !== '') fake.state.heads.add(head);
      }
      await delay(100);
    }
  })();
  return () => {
    polling = false;
  };
}

/** A clock that only moves when the night sleeps; `onSleep` runs at each sleep, before the clock moves. */
export interface StubClock {
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  sleeps: number[];
}

export function stubClock(start: number, onSleep?: (clock: StubClock) => Promise<void> | void): StubClock {
  let at = start;
  const clock: StubClock = {
    now: () => at,
    sleeps: [],
    sleep: async (ms) => {
      clock.sleeps.push(ms);
      await onSleep?.(clock);
      at += ms;
    },
  };
  return clock;
}

export interface World {
  root: string;
  work: string;
  /** The bare upstream the night clones; a test commits to it through `source`. */
  upstream: string;
  source: string;
  fork: string;
  fake: FakeGithub;
  tirion: FakeTirion;
  /** The environment of a night process: the fake Tirion and a token. */
  env: NodeJS.ProcessEnv;
  /** What `night-child.ts` reads: where the patient, the fake GitHub and the fork are. */
  configFile: string;
  cleanup(): Promise<void>;
  /** Dependencies for `startNight`; the clock is the stub. */
  deps(clock: StubClock): NightDeps;
}

/** One patient `upstream-owner/widgets` with a Windows-only failing test; the fake Tirion plays `steps`. */
export async function createWorld(steps: FakeStep[]): Promise<World> {
  const root = await mkdtemp(join(tmpdir(), 'winshift-watch-'));
  const cleanups: Array<() => Promise<void> | void> = [() => rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 })];
  const upstream = await patientRepo(root);
  const fork = join(root, 'fork.git');
  await mkdir(fork);
  await git(['init', '-q', '--bare'], { cwd: fork });
  const work = join(root, 'work');
  await mkdir(work);
  const fake = await startFakeGithub({ runStatuses: ['completed'], artifactZip: buildZip([{ name: 'witness.json', data: Buffer.from(JSON.stringify(LINUX)) }]) });
  cleanups.push(() => fake.server.close());
  cleanups.push(followWitnessHead(fork, fake));
  const tirion = await fakeTirion(steps);
  cleanups.push(() => tirion.cleanup());
  cleanups.push(startWatchdog(work, tirion, WATCHDOG_MS));
  const env = { ...tirion.env, GITHUB_TOKEN: 'tok' };
  const configFile = join(root, 'config.json');
  await writeFile(configFile, JSON.stringify({ cloneUrl: upstream, baseUrl: fake.server.url, pushUrl: fork }));
  await writeFile(join(work, 'patients.json'), JSON.stringify(PATIENTS));
  return {
    root,
    work,
    env,
    configFile,
    upstream,
    source: join(root, 'source'),
    fork,
    fake,
    tirion,
    async cleanup() {
      for (const cleanup of cleanups.reverse()) await cleanup();
    },
    deps: (clock) => ({
      workDir: work,
      env,
      now: clock.now,
      sleep: clock.sleep,
      cloneUrl: () => upstream,
      github: {
        baseUrl: fake.server.url,
        pushUrl: fork,
        winshiftRef: 'a'.repeat(40),
        fork: { sleep: async () => undefined, pollMs: 1 },
        wait: { sleep: (ms: number) => delay(Math.min(ms, 5)) },
        client: { sleep: (ms: number) => delay(Math.min(ms, 5)) },
      },
      tirionTimeoutSeconds: 120,
      reruns: 1,
      heartbeatMs: 3_600_000,
    }),
  };
}

export const PATIENTS = [{ upstream: 'upstream-owner/widgets' }];

export interface Exit {
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
}

/** `night` or `resume` as a separate process (`night-child.ts`), so a test can kill it. */
export function startChild(mode: 'night' | 'resume', w: World, extraEnv: NodeJS.ProcessEnv): { child: ChildProcess; exited: Promise<Exit> } {
  const file = fileURLToPath(new URL('../fixtures/night-child.ts', import.meta.url));
  let child!: ChildProcess;
  const exited = new Promise<Exit>((resolve) => {
    child = execFile(process.execPath, [file, mode, w.work, w.configFile], { env: { ...w.env, ...extraEnv }, windowsHide: true, maxBuffer: 10 * 1024 * 1024 }, (error, stdout, stderr) => {
      const failure = error as (Error & { code?: number | string; signal?: NodeJS.Signals }) | null;
      resolve({ code: failure === null ? 0 : typeof failure.code === 'number' ? failure.code : null, signal: failure?.signal ?? null, stdout, stderr });
    });
  });
  return { child, exited };
}

export async function waitFor(check: () => Promise<boolean> | boolean, timeoutMs: number, what: string): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await delay(50);
  }
  throw new Error(`timed out waiting for ${what}`);
}

export function pidAnswers(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** On Windows a killed process can answer `process.kill(pid, 0)` for a while: wait until it does not, before `resume`. */
export async function waitUntilGone(child: ChildProcess): Promise<void> {
  const pid = child.pid;
  if (pid === undefined) return;
  await waitFor(() => !pidAnswers(pid), 10_000, `the killed night (pid ${pid}) to be gone`);
}

/** Like `waitFor`, but fails at once, with the child's exit code, stdout and stderr, if `running` exits first. */
export async function waitForOrExit(check: () => Promise<boolean> | boolean, running: { exited: Promise<Exit> }, timeoutMs: number, what: string): Promise<void> {
  const state: { exit?: Exit } = {};
  void running.exited.then((exit) => {
    state.exit = exit;
  });
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    if (state.exit !== undefined) {
      const { code, signal, stdout, stderr } = state.exit;
      throw new Error(`the child exited (code ${code}, signal ${signal}) while waiting for ${what}\nstdout:\n${stdout}\nstderr:\n${stderr}`);
    }
    await delay(50);
  }
  throw new Error(`timed out waiting for ${what}`);
}

export async function writeStop(runDir: string): Promise<void> {
  await mkdir(runDir, { recursive: true });
  await writeFile(join(runDir, 'STOP'), 'stop\n');
}
