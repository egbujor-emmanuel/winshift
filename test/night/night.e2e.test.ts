/**
 * The required end-to-end test: a night over one tiny local patient (a bare git repository), with the fake Tirion and the
 * fake GitHub server. The first night process is killed with SIGKILL while Tirion works on the cluster; `resume` then
 * finishes the night without repeating the side effects that were already done.
 */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { after, test } from 'node:test';
import { localDate } from '../../src/night/paths.ts';
import { git } from '../../src/witness/git.ts';
import { fakeTirion, okResult } from '../fix/fake.ts';
import type { FakeTirion } from '../fix/fake.ts';
import { readJsonLines } from '../fixtures/child-process.ts';
import { commitFile } from '../witness/repo.ts';
import { startFakeGithub } from '../witness/server.ts';
import type { FakeGithub } from '../witness/server.ts';
import { buildZip } from '../witness/zip-builder.ts';

const CHILD = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'night-child.ts');
const LINUX = { status: 'completed', runner: 'node-test', totals: { total: 1, passed: 1, failed: 0, skipped: 0 }, failures: [] };
const TEST_FILE = "import assert from 'node:assert/strict';\nimport test from 'node:test';\nimport { join } from '../src/join.js';\n\ntest('joins with a slash', () => {\n  assert.equal(join('a', 'b'), 'a/b');\n});\n";
const cleanups: Array<() => Promise<void> | void> = [];

after(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup();
});

interface World {
  work: string;
  runDir: string;
  config: string;
  fake: FakeGithub;
  tirion: FakeTirion;
  fork: string;
}

async function patientRepo(root: string): Promise<string> {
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

async function world(): Promise<World> {
  const root = await mkdtemp(join(tmpdir(), 'winshift-night-'));
  cleanups.push(() => rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }));
  const upstream = await patientRepo(root);
  const fork = join(root, 'fork.git');
  await mkdir(fork);
  await git(['init', '-q', '--bare'], { cwd: fork });
  const work = join(root, 'work');
  await mkdir(work);
  await writeFile(join(work, 'patients.json'), JSON.stringify([{ upstream: 'upstream-owner/widgets' }]));
  const zip = buildZip([{ name: 'witness.json', data: Buffer.from(JSON.stringify(LINUX)) }]);
  const fake = await startFakeGithub({ runStatuses: ['completed'], artifactZip: zip });
  cleanups.push(() => fake.server.close());
  // The fake run must carry the head of the witness branch the night pushed last.
  // One git call at a time: an overlapping interval of git processes starves the whole machine on Windows.
  let polling = true;
  void (async () => {
    while (polling) {
      const head = await git(['for-each-ref', '--sort=-committerdate', '--count=1', '--format=%(objectname)', 'refs/heads/winshift/witness'], { cwd: fork }).catch(() => '');
      if (head !== '') fake.state.headSha = head;
      await delay(100);
    }
  })();
  cleanups.push(() => { polling = false; });
  const fixed = { write: { 'src/join.js': "export const join = (...parts) => parts.join('/');\n" }, result: okResult('sess-1', 'joined with a slash') };
  const tirion = await fakeTirion([{ hang: true, exit: 1 } as never, fixed]);
  cleanups.push(() => tirion.cleanup());
  const config = join(root, 'config.json');
  await writeFile(config, JSON.stringify({ cloneUrl: upstream, baseUrl: fake.server.url, pushUrl: fork }));
  return { work, runDir: join(work, 'runs', localDate(new Date())), config, fake, tirion, fork };
}

function start(mode: 'night' | 'resume', w: World): { child: ChildProcess; exited: Promise<{ code: number | null; signal: NodeJS.Signals | null; stdout: string; stderr: string }> } {
  let child!: ChildProcess;
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null; stdout: string; stderr: string }>((resolve) => {
    child = execFile(process.execPath, [CHILD, mode, w.work, w.config], { env: { ...w.tirion.env, GITHUB_TOKEN: 'tok' }, windowsHide: true, maxBuffer: 10 * 1024 * 1024 }, (error, stdout, stderr) => {
      const failure = error as (Error & { code?: number | string; signal?: NodeJS.Signals }) | null;
      resolve({ code: failure === null ? 0 : typeof failure.code === 'number' ? failure.code : null, signal: failure?.signal ?? null, stdout, stderr });
    });
  });
  return { child, exited };
}

async function waitFor(check: () => Promise<boolean>, timeoutMs: number, what: string): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await delay(50);
  }
  throw new Error(`timed out waiting for ${what}`);
}

function pidAnswers(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

type Event = Record<string, unknown> & { kind: string; seq: number };

test('a night killed mid-cluster with SIGKILL resumes and finishes without repeating side effects', { timeout: 280_000 }, async () => {
  const w = await world();
  const first = start('night', w);
  try {
    await waitFor(async () => (await w.tirion.calls()).length >= 1, 120_000, 'the first Tirion call');
  } catch (error) {
    first.child.kill('SIGKILL');
    const log = readJsonLines<Event>(join(w.runDir, 'events.jsonl')).slice(-15).map((event) => JSON.stringify(event).slice(0, 400)).join('\n');
    throw new Error(`${(error as Error).message}\nchild stderr:\n${(await first.exited).stderr}\nlast events:\n${log}`);
  }
  first.child.kill('SIGKILL');
  const killed = await first.exited;
  assert.equal(killed.signal, 'SIGKILL');
  assert.equal(existsSync(join(w.runDir, 'report.json')), false, 'a killed night writes no report');

  const pid = first.child.pid;
  if (pid !== undefined) await waitFor(async () => !pidAnswers(pid), 10_000, `the killed night (pid ${pid}) to be gone`);

  const resumed = await start('resume', w).exited;
  assert.equal(resumed.code, 0, `resume failed:\n${resumed.stderr}\n${resumed.stdout}`);

  const events = readJsonLines<Event>(join(w.runDir, 'events.jsonl'));
  const kinds = (kind: string): Event[] => events.filter((event) => event.kind === kind);
  assert.equal(kinds('night.start').length, 1);
  assert.equal(kinds('resume.night').length, 1);
  assert.equal(kinds('lock.takeover').length, 1, 'the dead process left a stale lock');
  for (const step of ['prepare', 'intake', 'flaky', 'clusters', 'witness', 'repair', 'report']) {
    assert.equal(kinds('step.done').filter((event) => event.step === step).length, 1, `${step} finished once`);
  }
  assert.equal(kinds('step.failed').length, 0, JSON.stringify(kinds('step.failed')));
  assert.deepEqual(events.map((event) => event.seq), events.map((_, index) => index + 1), 'seq keeps counting across the two processes');

  const [cluster] = kinds('cluster.result');
  assert.equal(kinds('cluster.result').length, 1);
  assert.equal(cluster?.status, 'accepted', JSON.stringify(cluster));
  assert.equal(cluster?.sessionId, 'sess-1');
  assert.ok((cluster?.checks as string[]).includes('linux-witness:passed'));

  // Completed side effects were not repeated: one fork, one witness push per commit, and Tirion ran twice (killed, then redone).
  assert.equal(w.fake.server.seen.filter((seen) => seen.method === 'POST' && seen.url.endsWith('/forks')).length, 1);
  assert.equal((await w.tirion.calls()).length, 2);
  const refs = await git(['for-each-ref', '--format=%(refname)', 'refs/heads/winshift/witness'], { cwd: w.fork });
  assert.equal(refs.split('\n').filter(Boolean).length, 2, 'the patient commit and the fix commit, once each');

  const report = JSON.parse(readFileSync(join(w.runDir, 'report.json'), 'utf8')) as { patients: Array<{ repo: string; clusters: Array<{ status: string }> }>; tirionCostMicros: number };
  assert.equal(report.patients[0]?.repo, 'upstream-owner/widgets');
  assert.equal(report.patients[0]?.clusters[0]?.status, 'accepted');
  assert.ok(report.tirionCostMicros > 0);
  assert.match(readFileSync(join(w.runDir, 'night.log'), 'utf8'), /cluster\.result/);

  // The Reporter opened exactly one draft pull request on the fork, once, and the morning report links it.
  assert.equal(w.fake.state.pulls.length, 1);
  assert.equal(w.fake.state.pulls[0]?.draft, true);
  assert.equal(kinds('pr.opened').length, 1);

  // The watch phase ran after the resume, on the virtual clock, and the night ended once.
  const watchRounds = events.filter((event) => event.kind === 'watch.round');
  assert.ok(watchRounds.length >= 1, 'at least one watch round');
  assert.equal(kinds('night.end').length, 1);
  const resumeIndex = events.findIndex((event) => event.kind === 'resume.night');
  const endIndex = events.findIndex((event) => event.kind === 'night.end');
  assert.ok(events.findIndex((event) => event.kind === 'watch.round') > resumeIndex, 'the watch phase ran after the resume');
  assert.ok(endIndex > events.findLastIndex((event) => event.kind === 'watch.round'), 'night.end follows the last watch round');
  assert.equal(w.fake.server.seen.some((seen) => /merge/.test(seen.url) || seen.url.includes('/repos/upstream-owner/widgets/pulls')), false);
  assert.match(String(w.fake.state.pulls[0]?.body), /sess-1/);
  assert.match(readFileSync(join(w.runDir, 'report.md'), 'utf8'), /pull\/1/);
  assert.match(readFileSync(join(w.runDir, 'report.html'), 'utf8'), /<!doctype html>/);
  assert.equal(report.patients[0]?.clusters[0]?.status, 'accepted');
});
