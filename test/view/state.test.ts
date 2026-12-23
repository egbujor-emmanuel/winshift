import assert from 'node:assert/strict';
import { test } from 'node:test';
import { initialState, reduce, viewState } from '../../src/view/state.js';
import { at, deepFreeze, loadNight } from './helpers.ts';

const events = loadNight();

test('the real night: two patients, their tests, clusters, outcomes and PRs', () => {
  const state = viewState(events);
  assert.equal(state.patients.length, 2);
  const [schema, trash] = state.patients;
  assert.ok(schema && trash);
  assert.equal(schema.repo, 'hyperjump-io/json-schema');
  assert.equal(schema.sha, '1df42ee110a3bb449f2b49d8ec962eb28028f7c5');
  assert.deepEqual(schema.tests, { total: 13616, passed: 13561, failed: 31, skipped: 24 });
  assert.deepEqual(schema.flaky, { deterministic: 31, flaky: 0 });
  assert.equal(schema.witness.windowsOnly, 31);
  assert.equal(schema.witness.conclusion, 'success');
  assert.equal(schema.clusters.length, 6);
  assert.equal(schema.clusters.filter((c) => c.outcome === 'accepted').length, 5);
  const waiting = schema.clusters.filter((c) => c.outcome === 'needs-person');
  assert.deepEqual(waiting.map((c) => c.cls), ['DRIVE_LETTER']);
  assert.deepEqual(schema.prs.map((pr) => pr.number).sort(), [1, 2, 3, 4, 5]);
  assert.equal(trash.repo, 'sindresorhus/trash-cli');
  assert.equal(trash.clusters.length, 1);
  assert.equal(trash.clusters[0]?.outcome, 'accepted');
  assert.deepEqual(trash.prs.map((pr) => pr.number), [1]);
});

test('the real night: the retried cluster is accepted, with its PR and every fix round', () => {
  const retried = viewState(events).patients[0]?.clusters.find((c) => c.id === 'c-1b0c18325fa1');
  assert.ok(retried);
  assert.equal(retried.outcome, 'accepted');
  assert.equal(retried.pr?.number, 1);
  assert.deepEqual(retried.fixes.map((f) => f.status), ['failed', 'patched']);
  assert.equal(retried.testCount, 7);
  assert.equal(retried.tests.length, 7);
});

test('the real night: heartbeats, watch rounds, no gaps, the night, the station and the totals', () => {
  const state = viewState(events);
  assert.equal(state.heartbeats.length, 71);
  assert.equal(state.watch.length, 10);
  assert.deepEqual(state.watch[0], { round: 1, accepted: 1, opened: 1, retried: 1, newFailures: 0, fixedUpstream: 0 });
  assert.deepEqual(state.gaps, []);
  assert.deepEqual(state.night, { date: '2026-12-22', startedAt: '2026-12-22T19:46:28.861Z', stopAt: '2026-12-23T01:46:28.828Z', hours: 6, stopDeclared: true, endedAt: '2026-12-23T01:46:28.845Z' });
  assert.deepEqual(state.station, { name: 'done', repo: null });
  assert.deepEqual(state.totals, { tests: 13621, failed: 36, windowsOnly: 36, clusters: 7, accepted: 6, needsPerson: 1, prs: 6, costMicros: 3_139_553 });
  assert.equal(state.log.length, 200);
  assert.equal(state.log.at(-1)?.seq, 249);
});

test('reduce does not change its input, and one by one gives the same state as viewState', () => {
  let state = deepFreeze(initialState());
  for (const event of events) state = deepFreeze(reduce(state, deepFreeze(structuredClone(event))));
  assert.deepEqual(state, viewState(events));
  assert.deepEqual(events.reduce(reduce, initialState()), viewState(events));
});

test('the station follows the events', () => {
  const steps: Array<[Parameters<typeof at>, string]> = [
    [[0, 'patient.start', { repo: 'a/b' }], 'intake'],
    [[1, 'intake.done', { repo: 'a/b', total: 3, failed: 2 }], 'flaky'],
    [[2, 'flaky.done', { repo: 'a/b' }], 'diagnose'],
    [[3, 'clusters.found', { repo: 'a/b', clusters: ['c-1 PATH_SEPARATOR x (1 test)', 'c-2 OTHER y (1 tests)'] }], 'witness'],
    [[4, 'witness.done', { repo: 'a/b' }], 'fix'],
    [[5, 'repair.fix', { clusterId: 'c-1', round: 0, status: 'patched' }], 'inspect'],
    [[6, 'repair.inspect', { clusterId: 'c-1', round: 0, accepted: true }], 'fix'],
    [[7, 'repair.fix', { clusterId: 'c-2', round: 0, status: 'patched' }], 'inspect'],
    [[8, 'repair.inspect', { clusterId: 'c-2', round: 0, accepted: true }], 'report'],
    [[9, 'pr.opened', { repo: 'a/b', clusterId: 'c-2', number: 4, url: 'https://github.com/x/y/pull/4', draft: true, created: true }], 'report'],
    [[10, 'patient.done', { repo: 'a/b' }], 'idle'],
    [[11, 'watch.round', { round: 1 }], 'watch'],
    [[12, 'watch.round_done', { round: 1 }], 'idle'],
    [[13, 'night.stop_requested'], 'stopped'],
    [[14, 'watch.round', { round: 2 }], 'stopped'],
    [[15, 'night.end', { date: '2026-12-22' }], 'done'],
  ];
  let state = initialState();
  for (const [args, station] of steps) {
    state = reduce(state, at(...args));
    assert.equal(state.station.name, station, args[1]);
  }
  assert.equal(state.patients[0]?.clusters[0]?.testCount, 1);
  assert.equal(state.totals.needsPerson, 1, 'c-1 has no PR when the night ends');
});

test('a heartbeat phase names the station only when none is named yet; a missing start time falls back to the last event', () => {
  let state = reduce(initialState(), at(0, 'heartbeat', { phase: 'a/b intake' }));
  assert.deepEqual(state.station, { name: 'intake', repo: 'a/b' });
  state = reduce(state, at(1, 'flaky.done', { repo: 'a/b' }));
  state = reduce(state, at(2, 'heartbeat', { phase: 'a/b intake' }));
  assert.equal(state.station.name, 'diagnose');
  assert.equal(reduce(initialState(), at(0, 'heartbeat', { phase: 'watch sleep until x' })).station.name, 'watch');
  assert.equal(reduce(initialState(), at(0, 'heartbeat', { phase: 'report' })).station.name, 'report');
  const bare = reduce(reduce(initialState(), at(0, 'night.start', { date: '2026-12-22' })), at(5, 'heartbeat', { phase: 'x' }));
  assert.equal(bare.night?.stopAt, at(5, 'x').ts);
  const hours = reduce(initialState(), at(0, 'night.start', { date: '2026-12-22', hours: 2 }));
  assert.equal(hours.night?.stopAt, '2026-12-22T22:00:00.000Z');
});

test('records that are not events are ignored, bad fields become zeros, unknown repos create a patient', () => {
  const base = initialState();
  assert.equal(reduce(base, null as never), base);
  assert.equal(reduce(base, { nope: 1 } as never), base);
  const state = reduce(base, at(0, 'intake.done', { repo: 'x/y', total: 'many', failed: Number.NaN }));
  assert.deepEqual(state.patients[0]?.tests, { total: 0, passed: 0, failed: 0, skipped: 0 });
  const orphan = reduce(base, at(1, 'repair.fix', { clusterId: 'c-9', round: 0, status: 'patched' }));
  assert.equal(orphan.patients.length, 0, 'a cluster event with no patient to hang it on only reaches the log');
  assert.equal(orphan.log.length, 1);
});

test('a repeated PR replaces the earlier one, and a late cluster result fills in the cluster', () => {
  let state = reduce(initialState(), at(0, 'patient.start', { repo: 'a/b' }));
  const pr = { repo: 'a/b', clusterId: 'c-1', number: 2, url: 'https://github.com/x/y/pull/2', draft: true };
  state = reduce(state, at(1, 'pr.opened', { ...pr, created: false }));
  state = reduce(state, at(2, 'pr.opened', { ...pr, created: true }));
  state = reduce(state, at(3, 'cluster.result', { repo: 'a/b', clusterId: 'c-1', cls: 'OTHER', evidence: 'boom', tests: ['t1', 't2'], costMicros: 5 }));
  const patient = state.patients[0];
  assert.equal(patient?.prs.length, 1);
  assert.equal(patient?.prs[0]?.created, true);
  assert.deepEqual([patient?.clusters[0]?.cls, patient?.clusters[0]?.testCount, patient?.clusters[0]?.costMicros], ['OTHER', 2, 5]);
  assert.equal(state.totals.costMicros, 5);
});
