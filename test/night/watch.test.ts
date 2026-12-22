/**
 * The watch phase of a night (fake GitHub, fake Tirion, stubbed clock and sleep): idle rounds until the stop time, a
 * deferred cluster retried in round 1, and the STOP file ending the shift within one sleep slice.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { startNight } from '../../src/night/night.ts';
import { localDate } from '../../src/night/paths.ts';
import { failResult, okResult } from '../fix/fake.ts';
import type { FakeStep } from '../fix/fake.ts';
import { readJsonLines } from '../fixtures/child-process.ts';
import { createWorld, FIXED_JOIN, PATIENTS, stubClock, writeStop } from './world.ts';
import type { World } from './world.ts';

type Event = Record<string, unknown> & { kind: string };

const FIXED: FakeStep = { write: { 'src/join.js': FIXED_JOIN }, result: okResult('sess-1', 'joined with a slash') };
const CUT_OFF: FakeStep[] = [1, 2, 3, 4, 5].map((n) => ({ stderr: 'error: provider stream failed', result: failResult(`cut-${n}`), exit: 1 }));
const MINUTE = 60_000;
const worlds: World[] = [];

after(async () => {
  for (const world of worlds) await world.cleanup();
});

async function world(steps: FakeStep[]): Promise<World> {
  const created = await createWorld(steps);
  worlds.push(created);
  return created;
}

function eventsOf(w: World, start: number): (kind: string) => Event[] {
  const events = readJsonLines<Event>(join(w.work, 'runs', localDate(new Date(start)), 'events.jsonl'));
  return (kind) => events.filter((event) => event.kind === kind);
}

test('idle rounds: one watch.round per 30 minutes of fake time until the stop time, then the report', { timeout: 280_000 }, async () => {
  const w = await world([FIXED]);
  const start = Date.now();
  const clock = stubClock(start);
  const summary = await startNight(w.deps(clock), 2, PATIENTS);
  const kinds = eventsOf(w, start);
  const rounds = kinds('watch.round');
  assert.equal(rounds.length, 4, 'rounds at 0, 30, 60 and 90 minutes of a 2 hour night');
  assert.deepEqual(rounds.map((round) => Date.parse(String(round.startedAt)) - start), [0, 30, 60, 90].map((minutes) => minutes * MINUTE));
  assert.equal(kinds('watch.round_done').length, 4);
  assert.equal(kinds('night.end').length, 1);
  assert.ok(clock.sleeps.every((ms) => ms <= MINUTE), 'every sleep is one slice of at most 60 s');
  assert.equal((await w.tirion.calls()).length, 1, 'idle rounds run no Fixer');
  assert.equal(w.fake.state.pulls.length, 1);
  assert.match(readFileSync(summary.reportFile, 'utf8'), /Watch/);
});

test('a cluster deferred in the first pass is retried in round 1 and accepted', { timeout: 280_000 }, async () => {
  const w = await world([...CUT_OFF, FIXED]);
  const start = Date.now();
  const summary = await startNight(w.deps(stubClock(start)), 3, PATIENTS);
  const kinds = eventsOf(w, start);
  const results = kinds('cluster.result').map((event) => event.status);
  assert.deepEqual(results, ['deferred', 'accepted']);
  const [retry] = kinds('watch.retry');
  assert.equal(retry?.round, 1);
  assert.equal(retry?.status, 'accepted');
  assert.equal((await w.tirion.calls()).length, 6, '5 cut-off sessions, then the retry');
  assert.equal(kinds('pr.opened').length, 1);
  assert.equal(w.fake.state.pulls.length, 1);
  const report = JSON.parse(readFileSync(join(summary.runDir, 'report.json'), 'utf8')) as { patients: Array<{ clusters: Array<{ status: string }> }> };
  assert.equal(report.patients[0]?.clusters[0]?.status, 'accepted');
});

test('a STOP file ends the night within one sleep slice and is reported', { timeout: 280_000 }, async () => {
  const w = await world([FIXED]);
  const start = Date.now();
  const runDir = join(w.work, 'runs', localDate(new Date(start)));
  let stopped = -1;
  const clock = stubClock(start, async (current) => {
    if (stopped < 0 && current.sleeps.length === 3) {
      await writeStop(runDir);
      stopped = current.sleeps.length;
    }
  });
  const summary = await startNight(w.deps(clock), 10, PATIENTS);
  const kinds = eventsOf(w, start);
  assert.equal(kinds('watch.round').length, 1);
  assert.equal(clock.sleeps.length, stopped, 'no sleep started after the stop file appeared');
  assert.equal(kinds('night.stop_requested').length, 1);
  assert.equal(kinds('night.end').length, 1);
  assert.match(readFileSync(summary.reportFile, 'utf8'), /stop/i);
});
