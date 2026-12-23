/**
 * A patient whose first pass failed at prepare (the clone) is recovered in a watch round: its cluster is fixed and gets a
 * draft PR on our fork, once, also across a SIGKILL in the middle of the recovery pass.
 */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { startNight } from '../../src/night/night.ts';
import { localDate } from '../../src/night/paths.ts';
import { okResult } from '../fix/fake.ts';
import type { FakeStep } from '../fix/fake.ts';
import { readJsonLines } from '../fixtures/child-process.ts';
import { createWorld, FIXED_JOIN, PATIENTS, startChild, stubClock, waitFor, waitForOrExit, waitUntilGone, writeStop } from './world.ts';
import type { World } from './world.ts';

type Event = Record<string, unknown> & { kind: string };

const FIXED: FakeStep = { write: { 'src/join.js': FIXED_JOIN }, result: okResult('sess-1', 'joined with a slash') };
const HANG = { hang: true, exit: 1 } as unknown as FakeStep;
const worlds: World[] = [];

after(async () => {
  for (const world of worlds) await world.cleanup();
});

async function world(steps: FakeStep[]): Promise<World> {
  const created = await createWorld(steps);
  worlds.push(created);
  return created;
}

test('a patient whose clone failed in the first pass is recovered in watch round 1 and gets a draft PR', { timeout: 280_000 }, async () => {
  const w = await world([FIXED]);
  const start = Date.now();
  let clones = 0;
  const deps = { ...w.deps(stubClock(start)), cloneUrl: () => (clones++ === 0 ? join(w.root, 'missing.git') : w.upstream) };
  await startNight(deps, 2, PATIENTS);
  const events = readJsonLines<Event>(join(w.work, 'runs', localDate(new Date(start)), 'events.jsonl'));
  const of = (kind: string): Event[] => events.filter((event) => event.kind === kind);
  assert.equal(of('step.failed')[0]?.step, 'prepare');
  assert.equal(of('net.retry').length, 0, 'a missing repository is not a transient error');
  const [recovered] = of('watch.patient_recovered');
  assert.equal(of('watch.patient_recovered').length, 1);
  assert.equal(recovered?.round, 1);
  assert.equal(recovered?.clusters, 1);
  assert.equal(of('watch.patient_still_failing').length, 0);
  assert.deepEqual(of('cluster.result').map((event) => event.status), ['accepted']);
  assert.equal(of('pr.opened').length, 1);
  assert.equal(w.fake.state.pulls.length, 1);
  assert.equal((await w.tirion.calls()).length, 1);
});

test('a recovery that still fails is logged and tried again next round', { timeout: 280_000 }, async () => {
  const w = await world([FIXED]);
  const start = Date.now();
  let clones = 0;
  const deps = { ...w.deps(stubClock(start)), cloneUrl: () => (clones++ < 2 ? join(w.root, 'missing.git') : w.upstream) };
  await startNight(deps, 2, PATIENTS);
  const events = readJsonLines<Event>(join(w.work, 'runs', localDate(new Date(start)), 'events.jsonl'));
  const failing = events.filter((event) => event.kind === 'watch.patient_still_failing');
  assert.equal(failing.length, 1);
  assert.equal(failing[0]?.round, 1);
  assert.equal(failing[0]?.step, 'prepare');
  assert.match(String(failing[0]?.error), /git clone failed/);
  const recovered = events.filter((event) => event.kind === 'watch.patient_recovered');
  assert.equal(recovered.length, 1);
  assert.equal(recovered[0]?.round, 2);
  assert.equal(w.fake.state.pulls.length, 1);
});

test('a night killed in the middle of the recovery pass resumes it without a repeated side effect', { timeout: 290_000 }, async () => {
  const w = await world([HANG, FIXED]);
  const eventsFile = join(w.work, 'runs', localDate(new Date()), 'events.jsonl');
  const events = (): Event[] => (existsSync(eventsFile) ? readJsonLines<Event>(eventsFile) : []);
  const count = (kind: string): number => events().filter((event) => event.kind === kind).length;
  const goodUrl = w.upstream;
  const writeConfig = (cloneUrl: string): Promise<void> => writeFile(w.configFile, JSON.stringify({ cloneUrl, baseUrl: w.fake.server.url, pushUrl: w.fork }));
  await writeConfig(join(w.root, 'missing.git'));
  const env = { WINSHIFT_WATCH_MINUTES: '0.05' };
  const first = startChild('night', w, env);
  await waitFor(() => count('watch.patient_still_failing') >= 1, 200_000, 'the first failed recovery');
  await writeConfig(goodUrl);
  await waitFor(async () => (await w.tirion.calls()).length >= 1, 120_000, 'the Fixer working on the recovered cluster');
  first.child.kill('SIGKILL');
  assert.equal((await first.exited).signal, 'SIGKILL');
  await waitUntilGone(first.child);
  const resumed = startChild('resume', w, env);
  await waitForOrExit(() => count('cluster.result') >= 1, resumed, 200_000, 'the recovered cluster accepted after the resume');
  await writeStop(join(w.work, 'runs', localDate(new Date())));
  const done = await resumed.exited;
  assert.equal(done.code, 0, `resume failed:\n${done.stderr}\n${done.stdout}`);
  assert.equal(count('watch.patient_recovered'), 1);
  assert.deepEqual(events().filter((event) => event.kind === 'cluster.result').map((event) => event.status), ['accepted']);
  assert.equal((await w.tirion.calls()).length, 2, 'the killed Fixer run once, then the redo');
  assert.equal(w.fake.state.pulls.length, 1);
  assert.equal(count('pr.opened'), 1);
});
