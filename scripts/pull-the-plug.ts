// The pull-the-plug demo: `npm run demo:plug -- [--hold-before-kill <s>] [--hold-before-resume <s>] [--wait-for-kill]`.
// This script builds a tiny world (a local patient repository, a local bare "fork", the fake GitHub server and the fake
// Tirion from the tests), starts a real `night` child process, kills it with SIGKILL while Tirion works, starts a real
// `resume` child process and counts what happened. It narrates what the script itself does; it never pretends to be a shell.
import { execFile } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, posix, win32 } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { LOCK_GRACE_MS } from '../src/night/lock.ts';
import { localDate } from '../src/night/paths.ts';
import { redactProfile } from '../src/util/redact.ts';
import { git } from '../src/witness/git.ts';
import { fakeTirion, okResult } from '../test/fix/fake.ts';
import { followWitnessHead, waitUntilGone } from '../test/night/world.ts';
import { commitFile } from '../test/witness/repo.ts';
import { startFakeGithub } from '../test/witness/server.ts';
import { buildZip } from '../test/witness/zip-builder.ts';

const CHILD = join(import.meta.dirname, '..', 'test', 'fixtures', 'night-child.ts');
const LINUX = { status: 'completed', runner: 'node-test', totals: { total: 1, passed: 1, failed: 0, skipped: 0 }, failures: [] };
const TEST_FILE = "import assert from 'node:assert/strict';\nimport test from 'node:test';\nimport { join } from '../src/join.js';\n\ntest('joins with a slash', () => {\n  assert.equal(join('a', 'b'), 'a/b');\n});\n";
const SHOW = /night\.start|patient\.start|step\.done|intake\.done|clusters\.found|witness\.done|tirion|repair\.|cluster\.result|pr\.opened|resume\.night|resume\.from_checkpoint|lock\.takeover|patient\.done|watch\.round |step\.skipped|already|night\.end|workflow\.resumed|replay/;
const MAX_HOLD_SECONDS = 60;
const TIRION_START_TIMEOUT_MS = 120_000;
const WAIT_FOR_KILL_MS = 10 * 60_000;

interface Options {
  holdBeforeKill: number;
  holdBeforeResume: number;
  waitForKill: boolean;
}

interface Exit {
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
}

/** Print through the profile redaction: no line of this script shows the user's profile or temp path. */
function print(text: string): void {
  process.stdout.write(`${redactProfile(text)}\n`);
}

/**
 * Writes a folder under the temp folder the way the judge's shell spells it (`$env:TEMP\...` in PowerShell, `$TMPDIR/...` or
 * `/tmp/...` elsewhere), so the printed line pastes as it is and shows no profile path. A folder outside the temp folder is
 * returned unchanged.
 */
export function shellPath(dir: string, tmp: string, platform: NodeJS.Platform, tmpdirVar: string | undefined): string {
  const windows = platform === 'win32';
  const flavour = windows ? win32 : posix;
  const rel = flavour.relative(tmp, dir);
  if (rel === '..' || rel.startsWith(`..${flavour.sep}`) || flavour.isAbsolute(rel)) return dir;
  const prefix = windows ? '$env:TEMP' : tmpdirVar === undefined || tmpdirVar === '' ? '/tmp' : '$TMPDIR';
  return rel === '' ? prefix : `${prefix}${flavour.sep}${rel}`;
}

function shown(dir: string): string {
  return shellPath(dir, tmpdir(), process.platform, process.env.TMPDIR);
}

function say(text: string): void {
  print(process.stdout.isTTY ? `\n\x1b[1;33m${text}\x1b[0m` : `\n${text}`);
}

function seconds(flag: string, raw: string | undefined, fallback: number): number {
  if (raw === undefined) return fallback;
  const value = /^\d+(\.\d+)?$/.test(raw.trim()) ? Number(raw) : Number.NaN;
  if (!Number.isFinite(value) || value < 0 || value > MAX_HOLD_SECONDS) {
    throw new Error(`${flag} must be a number of seconds from 0 to ${MAX_HOLD_SECONDS}, got "${raw}"`);
  }
  return value;
}

function parseOptions(argv: string[]): Options {
  const { values } = parseArgs({
    args: argv,
    allowPositionals: false,
    options: {
      'hold-before-kill': { type: 'string' },
      'hold-before-resume': { type: 'string' },
      'wait-for-kill': { type: 'boolean' },
    },
  });
  return {
    holdBeforeKill: seconds('--hold-before-kill', values['hold-before-kill'], 0),
    holdBeforeResume: seconds('--hold-before-resume', values['hold-before-resume'], 1.5),
    waitForKill: values['wait-for-kill'] === true,
  };
}

async function patientRepo(root: string): Promise<{ upstream: string; fork: string }> {
  const source = join(root, 'source');
  await mkdir(source);
  await git(['init', '-q'], { cwd: source });
  await commitFile(source, 'package.json', '{"name":"tiny","version":"1.0.0","type":"module","scripts":{"test":"node --test"}}\n');
  await commitFile(source, 'src/join.js', "export const join = (...parts) => parts.join('\\\\');\n");
  await commitFile(source, 'test/join.test.js', TEST_FILE);
  const upstream = join(root, 'upstream.git');
  await git(['clone', '-q', '--bare', source, upstream], { cwd: root });
  const fork = join(root, 'fork.git');
  await mkdir(fork);
  await git(['init', '-q', '--bare'], { cwd: fork });
  return { upstream, fork };
}

async function setup() {
  const root = await mkdtemp(join(tmpdir(), 'winshift-plug-'));
  const { upstream, fork } = await patientRepo(root);
  const work = join(root, 'work');
  await mkdir(work);
  await writeFile(join(work, 'patients.json'), JSON.stringify([{ upstream: 'upstream-owner/widgets' }]));
  const fake = await startFakeGithub({ runStatuses: ['completed'], artifactZip: buildZip([{ name: 'witness.json', data: Buffer.from(JSON.stringify(LINUX)) }]) });
  const stopFollow = followWitnessHead(fork, fake);
  const fixed = { write: { 'src/join.js': "export const join = (...parts) => parts.join('/');\n" }, result: okResult('sess-1', 'joined with a slash') };
  const tirion = await fakeTirion([{ hang: true, exit: 1 } as never, fixed]);
  const config = join(root, 'config.json');
  await writeFile(config, JSON.stringify({ cloneUrl: upstream, baseUrl: fake.server.url, pushUrl: fork }));
  const runDir = join(work, 'runs', localDate(new Date()));
  await mkdir(runDir, { recursive: true });
  const stop = async (): Promise<void> => {
    stopFollow();
    await fake.server.close();
    await tirion.cleanup();
  };
  return { root, work, config, fake, tirion, fork, runDir, stop };
}

type World = Awaited<ReturnType<typeof setup>>;

function startChild(mode: 'night' | 'resume', w: World): { child: ChildProcess; exited: Promise<Exit> } {
  let child!: ChildProcess;
  const exited = new Promise<Exit>((done) => {
    child = execFile(process.execPath, [CHILD, mode, w.work, w.config], { env: { ...w.tirion.env, GITHUB_TOKEN: 'tok' }, windowsHide: true, maxBuffer: 10 * 1024 * 1024 }, (error, stdout, stderr) => {
      const failure = error as (Error & { code?: number | string; signal?: NodeJS.Signals }) | null;
      done({ code: failure === null ? 0 : typeof failure.code === 'number' ? failure.code : null, signal: failure?.signal ?? null, stdout, stderr });
    });
  });
  return { child, exited };
}

/** Prints the interesting lines of the run's night.log as it grows. */
function logTailer(runDir: string): () => void {
  let printed = 0;
  return () => {
    const file = join(runDir, 'night.log');
    if (!existsSync(file)) return;
    const lines = readFileSync(file, 'utf8').split('\n').filter(Boolean);
    for (const line of lines.slice(printed)) {
      if (SHOW.test(line)) print(line.replace(/^\S+T(\d\d:\d\d:\d\d)\.\d+Z/, '$1').slice(0, 300));
    }
    printed = lines.length;
  };
}

async function hold(secondsToWait: number, tail: () => void): Promise<void> {
  const until = Date.now() + secondsToWait * 1000;
  while (Date.now() < until) {
    tail();
    await delay(Math.min(100, Math.max(1, until - Date.now())));
  }
  tail();
}

async function waitForTirion(w: World, night: { exited: Promise<Exit> }, tail: () => void): Promise<void> {
  const state: { exit?: Exit } = {};
  void night.exited.then((exit) => {
    state.exit = exit;
  });
  const deadline = Date.now() + TIRION_START_TIMEOUT_MS;
  while ((await w.tirion.calls()).length < 1) {
    if (state.exit !== undefined) throw new Error(`the night process ended (code ${state.exit.code}) before Tirion started:\n${state.exit.stderr}`);
    if (Date.now() > deadline) throw new Error('Tirion did not start within two minutes');
    tail();
    await delay(100);
  }
}

async function waitForExit(running: { exited: Promise<Exit> }, tail: () => void): Promise<Exit> {
  let done = false;
  const exit = running.exited.then((result) => {
    done = true;
    return result;
  });
  while (!done) {
    tail();
    await delay(100);
  }
  tail();
  return exit;
}

interface Counts {
  forks: number;
  pushes: number;
  sessions: number;
  prs: number;
}

async function count(w: World): Promise<Counts> {
  const refs = await git(['for-each-ref', '--format=%(refname)', 'refs/heads/winshift/witness'], { cwd: w.fork });
  return {
    forks: w.fake.server.seen.filter((seen) => seen.method === 'POST' && seen.url.endsWith('/forks')).length,
    pushes: refs.split('\n').filter(Boolean).length,
    sessions: (await w.tirion.calls()).length,
    prs: w.fake.state.pulls.length,
  };
}

/** What differs from the promise: one draft PR, one witness push per commit (two), two Tirion sessions, a clean resume. */
function differences(counts: Counts, resumed: Exit): string[] {
  const found: string[] = [];
  if (resumed.code !== 0) found.push(`resume exited with code ${resumed.code} (expected 0): ${resumed.stderr.trim().slice(0, 500)}`);
  if (counts.prs !== 1) found.push(`draft PRs: ${counts.prs} (expected 1)`);
  if (counts.pushes !== 2) found.push(`witness pushes: ${counts.pushes} (expected 2, one per commit)`);
  if (counts.sessions !== 2) found.push(`Tirion sessions: ${counts.sessions} (expected 2, the killed one and the redo)`);
  return found;
}

/** Waits until the night process has exited by any outside means; fails after WAIT_FOR_KILL_MS. */
async function waitForOutsideKill(first: { child: ChildProcess; exited: Promise<Exit> }): Promise<void> {
  const stop = new AbortController();
  const timeout = delay(WAIT_FOR_KILL_MS, 'timeout', { signal: stop.signal }).catch(() => 'cancelled');
  const winner = await Promise.race([first.exited.then(() => 'exited'), timeout]);
  stop.abort();
  if (winner === 'timeout') throw new Error(`nobody pulled the plug within ${WAIT_FOR_KILL_MS / 60_000} minutes (pid ${first.child.pid} is still running)`);
}

function killCommand(pid: number | undefined): string {
  return process.platform === 'win32' ? `Stop-Process -Id ${pid} -Force` : `kill -9 ${pid}`;
}

async function killTheNight(w: World, options: Options, first: { child: ChildProcess; exited: Promise<Exit> }, tail: () => void): Promise<void> {
  if (options.waitForKill) {
    say(`Tirion is fixing the cluster. Pull the plug yourself, from another terminal:\n  ${killCommand(first.child.pid)}`);
    await waitForOutsideKill(first);
  } else {
    await hold(options.holdBeforeKill, tail);
    say(`Tirion is fixing the cluster. Pulling the plug: SIGKILL pid ${first.child.pid}.`);
    first.child.kill('SIGKILL');
  }
  await first.exited;
  await waitUntilGone(first.child);
  tail();
  const reported = existsSync(join(w.runDir, 'report.json'));
  say(reported ? 'The night process is dead, but it had already written a report. Restarting it with resume.' : 'The night process is dead before writing its report. Restarting it with resume.');
  print(`resume waits for the dead night's lock to go stale (about ${LOCK_GRACE_MS / 1000} s), then takes it over.`);
}

async function pullThePlug(w: World, options: Options, tail: () => void): Promise<number> {
  say('Starting a night on one tiny patient (local fake GitHub, fake Tirion).');
  const first = startChild('night', w);
  await waitForTirion(w, first, tail);
  await killTheNight(w, options, first, tail);
  await hold(options.holdBeforeResume, tail);
  const resumed = await waitForExit(startChild('resume', w), tail);
  const counts = await count(w);
  say(`forks created: ${counts.forks}   witness pushes: ${counts.pushes}   Tirion sessions: ${counts.sessions} (killed, then redone)   draft PRs: ${counts.prs}`);
  const problems = differences(counts, resumed);
  for (const problem of problems) print(`DIFFERS: ${problem}`);
  return problems.length === 0 ? 0 : 1;
}

async function main(): Promise<number> {
  const options = parseOptions(process.argv.slice(2));
  const w = await setup();
  try {
    print(`Watch it, from the repository root: node bin/winshift.ts view --run "${shown(w.runDir)}"`);
    const code = await pullThePlug(w, options, logTailer(w.runDir));
    print(`The world stays in "${shown(w.root)}" (events.jsonl and the report are in "${shown(w.runDir)}").`);
    return code;
  } finally {
    await w.stop();
  }
}

if (import.meta.main) {
  let exitCode = 1;
  try {
    exitCode = await main();
  } catch (error) {
    print(`error: ${(error as Error).message}`);
    exitCode = 2;
  }
  process.stdout.write('', () => process.exit(exitCode));
}
