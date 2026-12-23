import assert from 'node:assert/strict';
import { test } from 'node:test';
import { viewState } from '../../src/view/state.js';
import { agentSpans, checkStates, checkpoints, formatClock, formatDuration, gapSentences, handoffs, initialPlayhead, markers, morningSentence, nightBounds, openedMessage, parseEventsText, pulses, splitEvidence, stateAt } from '../../src/view/timeline.js';
import { at, loadNight } from './helpers.ts';

const events = loadNight();
const { start, end } = nightBounds(events);
const prCount = (t: number) => stateAt(events, t).patients.reduce((sum, p) => sum + p.prs.length, 0);

test('nightBounds runs from night.start to night.end, or to the last event while the night is live', () => {
  assert.equal(new Date(start).toISOString(), '2026-12-22T19:46:28.861Z');
  assert.equal(new Date(end).toISOString(), '2026-12-23T01:46:28.845Z');
  const live = nightBounds(events.slice(0, 40));
  assert.equal(live.start, start);
  assert.equal(live.end, Date.parse(events[39]?.ts ?? ''));
  assert.deepEqual(nightBounds([]), { start: 0, end: 0 });
});

test('initialPlayhead: a finished night opens on its end; autoplay and live start at the beginning', () => {
  const bounds = { start, end };
  assert.equal(initialPlayhead('replay', bounds, false), end);
  assert.equal(initialPlayhead('replay', bounds, true), start);
  assert.equal(initialPlayhead('live', bounds, false), start);
  assert.equal(initialPlayhead('live', bounds, true), start);
  assert.equal(initialPlayhead('replay', { start: 0, end: 0 }, false), 0);
});

test('stateAt the end of the night is viewState of every event; before the night it is empty', () => {
  assert.deepEqual(stateAt(events, end), viewState(events));
  assert.deepEqual(stateAt(events, start - 1), viewState([]));
});

test('stateAt the first pr.opened has exactly one PR, and the PRs only ever grow', () => {
  const first = events.find((e) => e.kind === 'pr.opened');
  const firstAt = Date.parse(first?.ts ?? '');
  assert.equal(prCount(firstAt - 1), 0);
  assert.equal(prCount(firstAt), 1);
  assert.equal(prCount(end), 6);
});

test('checkpoints plus stateAt at 50 seeded times equals reducing from scratch', () => {
  const known = checkpoints(events);
  assert.equal(known.states.length, 1 + Math.floor(events.length / 25));
  let seed = 20261222;
  for (let i = 0; i < 50; i += 1) {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    const t = start + Math.floor((seed / 4294967296) * (end - start));
    const expected = viewState(events.filter((e) => Date.parse(e.ts ?? '') <= t));
    assert.deepEqual(stateAt(events, t, known), expected, `at ${new Date(t).toISOString()}`);
  }
});

test('agentSpans: each patient has Intake, Flaky, Diagnostician and Witness; one Fixer span per repair.fix', () => {
  const spans = agentSpans(events);
  for (const repo of ['hyperjump-io/json-schema', 'sindresorhus/trash-cli']) {
    for (const agent of ['Intake', 'Flaky rerun', 'Diagnostician', 'Linux witness']) {
      assert.equal(spans.filter((s) => s.repo === repo && s.agent === agent).length, 1, `${repo} ${agent}`);
    }
  }
  const [intake] = spans;
  assert.equal(intake?.detail, '13,616 tests, 31 failed');
  assert.equal(spans.find((s) => s.agent === 'Flaky rerun')?.detail, '31 failed again, 0 flaky');
  assert.equal(spans.find((s) => s.agent === 'Diagnostician')?.detail, '6 causes');
  const witness = spans.find((s) => s.agent === 'Linux witness');
  assert.equal(witness?.detail, '31 pass on Linux: Windows-only');
  assert.equal(witness?.runId, 51154736873);
  const fixers = spans.filter((s) => s.agent === 'Fixer');
  assert.equal(fixers.length, events.filter((e) => e.kind === 'repair.fix').length);
  assert.equal(fixers.length, 12);
  assert.deepEqual(fixers.filter((s) => s.clusterId === 'c-1b0c18325fa1').map((s) => [s.attempt, s.status]), [[1, 'failed'], [2, 'done']]);
});

test('agentSpans: Inspector spans carry the real failed checks; six Reporter spans are draft PRs; watch rounds are Reporter spans', () => {
  const spans = agentSpans(events);
  const inspectors = spans.filter((s) => s.agent === 'Inspector');
  assert.equal(inspectors.length, 10);
  assert.equal(inspectors.filter((s) => s.status === 'rejected').length, 4);
  assert.ok(inspectors.filter((s) => s.status === 'rejected').every((s) => s.detail === 'rejected: anti-cheat'));
  assert.ok(inspectors.filter((s) => s.status === 'accepted').every((s) => s.detail === 'accepted'));
  const reporters = spans.filter((s) => s.agent === 'Reporter');
  const prs = reporters.filter((s) => s.clusterId !== undefined);
  assert.deepEqual(prs.map((s) => s.prNumber).sort(), [1, 1, 2, 3, 4, 5]);
  assert.equal(prs.find((s) => s.prNumber === 2)?.detail, 'draft PR #2');
  assert.ok(prs.every((s) => s.url?.startsWith('https://github.com/')));
  const watch = reporters.filter((s) => s.clusterId === undefined);
  assert.equal(watch.length, 10);
  assert.deepEqual(watch.slice(0, 2).map((s) => s.label), ['watch round 1', 'watch round 2']);
  assert.ok(spans.every((s) => s.start <= s.end));
});

test('handoffs all point forward in time, and the chain of a cluster is connected', () => {
  const spans = agentSpans(events);
  const links = handoffs(spans);
  assert.ok(links.length > 20);
  for (const { from, to } of links) {
    assert.ok(from < to);
    assert.ok((spans[to]?.end ?? 0) >= (spans[from]?.end ?? 1), `${spans[from]?.label} to ${spans[to]?.label}`);
    assert.ok((spans[to]?.start ?? 0) >= (spans[from]?.start ?? 1));
  }
  const chain = links.filter(({ from }) => spans[from]?.repo === 'sindresorhus/trash-cli').map(({ from, to }) => `${spans[from]?.agent}>${spans[to]?.agent}`);
  assert.deepEqual(chain, ['Intake>Flaky rerun', 'Flaky rerun>Diagnostician', 'Diagnostician>Linux witness', 'Linux witness>Fixer', 'Fixer>Inspector', 'Inspector>Reporter']);
  assert.deepEqual(handoffs([]), []);
});

test('pulses: one beat per heartbeat, on the patient being worked on; the real night has no gap', () => {
  const found = pulses(events);
  assert.equal(found.beats.length, events.filter((e) => e.kind === 'heartbeat').length);
  assert.equal(found.beats[0]?.repo, 'hyperjump-io/json-schema');
  assert.equal(found.beats.at(-1)?.repo, '');
  assert.deepEqual(found.gaps, []);
});

test('pulses: a pulled plug is a gap with the steps that were kept', () => {
  const night = [
    at(0, 'night.start', { date: '2026-12-22', hours: 6 }),
    at(1, 'heartbeat', { phase: 'a/b intake' }),
    at(2, 'resume.night'),
    at(2, 'resume.from_checkpoint', { workflowRunId: 'w', completedStepIds: ['intake', 'witness'], nextStepIds: ['repair'] }),
    at(7, 'heartbeat', { phase: 'cluster c-1' }),
  ];
  const { beats, gaps } = pulses(night);
  assert.deepEqual(beats.map((b) => b.repo), ['a/b', 'a/b']);
  assert.equal(gaps.length, 1);
  assert.equal(gaps[0]?.to - gaps[0]?.from, 60_000);
  assert.deepEqual(gaps[0]?.completedStepIds, ['intake', 'witness']);
  assert.deepEqual(gaps[0]?.nextStepIds, ['repair']);
});

test('markers: causes, fixes, inspections, needs a person and draft PRs, on their patient', () => {
  const found = markers(events);
  const count = (kind: string) => found.filter((m) => m.kind === kind).length;
  assert.equal(count('cluster'), 7);
  assert.equal(count('fix'), 10);
  assert.equal(count('accepted'), 6);
  assert.equal(count('rejected'), 4);
  assert.equal(count('needs-person'), 2);
  assert.equal(count('pr'), 6);
  const pr = found.find((m) => m.kind === 'pr' && m.number === 2);
  assert.equal(pr?.label, 'PR #2');
  assert.equal(pr?.url, 'https://github.com/egbujor-emmanuel/json-schema/pull/2');
  assert.equal(pr?.repo, 'hyperjump-io/json-schema');
  assert.deepEqual(found.filter((m) => m.kind === 'cluster').slice(0, 4).map((m) => m.label), ['Short path', 'Path separator', 'Drive letter', 'Other']);
  assert.equal(found.find((m) => m.kind === 'rejected')?.label, 'Rejected: anti-cheat');
});

test('splitEvidence finds every backslash and every drive letter', () => {
  const parts = splitEvidence('./src\\bundle\\x');
  assert.equal(parts.filter((p) => p.kind === 'backslash').length, 2);
  assert.equal(parts.map((p) => p.text).join(''), './src\\bundle\\x');
  assert.deepEqual(splitEvidence('C:\\Users\\a and E:/b'), [
    { text: 'C:', kind: 'drive' }, { text: '\\', kind: 'backslash' }, { text: 'Users', kind: 'plain' }, { text: '\\', kind: 'backslash' },
    { text: 'a and ', kind: 'plain' }, { text: 'E:', kind: 'drive' }, { text: '/b', kind: 'plain' },
  ]);
  assert.deepEqual(splitEvidence('plain text, a note: not a drive'), [{ text: 'plain text, a note: not a drive', kind: 'plain' }]);
  assert.deepEqual(splitEvidence(''), []);
});

test('parseEventsText reads the real night, skips and counts a bad line, and reads an empty file as no events', () => {
  const text = readNightText();
  const whole = parseEventsText(text);
  assert.equal(whole.events.length, events.length);
  assert.equal(whole.skipped, 0);
  assert.deepEqual(parseEventsText(text.replaceAll('\n', '\r\n')).events, whole.events);
  const lines = text.split('\n').filter((l) => l !== '');
  const damaged = parseEventsText([...lines.slice(0, 5), '{"half":', ...lines.slice(5)].join('\n'));
  assert.equal(damaged.events.length, events.length);
  assert.equal(damaged.skipped, 1);
  assert.deepEqual(parseEventsText(''), { events: [], skipped: 0 });
  assert.deepEqual(parseEventsText('\n  \n'), { events: [], skipped: 0 });
});

test('parseEventsText rejects a line that is not an object with a time, a seq and a kind', () => {
  const bad = ['[1]', '"text"', 'null', '{"ts":"2026-12-22T20:00:00Z","seq":1}', '{"ts":"nope","seq":1,"kind":"a"}', '{"ts":"2026-12-22T20:00:00Z","seq":"1","kind":"a"}', '{"ts":"2026-12-22T20:00:00Z","seq":1,"kind":3}'];
  const good = '{"ts":"2026-12-22T20:00:00Z","seq":1,"kind":"heartbeat"}';
  const parsed = parseEventsText([...bad, good].join('\n'));
  assert.equal(parsed.events.length, 1);
  assert.equal(parsed.skipped, bad.length);
});

test('openedMessage names the file, the events and the night, or says what to pick', () => {
  const parsed = parseEventsText(readNightText());
  assert.deepEqual(openedMessage('events.jsonl', parsed), { ok: true, message: 'Opened events.jsonl: 249 events, night of 2026-12-22' });
  assert.match(openedMessage('x.jsonl', { events: parsed.events, skipped: 2 }).message, /, 2 lines skipped$/);
  assert.match(openedMessage('x.jsonl', { events: parsed.events, skipped: 1 }).message, /, 1 line skipped$/);
  const none = openedMessage('x.txt', { events: [], skipped: 3 });
  assert.equal(none.ok, false);
  assert.equal(none.message, 'This file has no WinShift events. Pick runs/<date>/events.jsonl from a WinShift work folder.');
  const { message } = openedMessage('y.jsonl', { events: [{ ts: '2026-11-03T10:00:00Z', seq: 1, kind: 'heartbeat' }], skipped: 0 });
  assert.match(message, /night of 2026-11-03$/);
});

test('formatClock and formatDuration read as a maintainer would say them', () => {
  assert.equal(formatClock(Date.parse('2026-12-22T19:46:28.861Z')), '19:46');
  assert.equal(formatDuration(72_000), '1 min 12 s');
  assert.equal(formatDuration(120_000), '2 min');
  assert.equal(formatDuration(12_400), '12 s');
  assert.equal(formatDuration((2 * 60 + 28) * 60_000), '2 h 28 min');
  assert.equal(formatDuration(-5), '0 s');
});

test('gapSentences name the real times and the steps that were kept', () => {
  const from = Date.parse('2026-12-22T21:04:00Z');
  const gap = { from, to: from + 72_000, completedStepIds: ['input', 'prepare', 'intake', 'flaky', 'clusters', 'witness'], nextStepIds: ['repair'] };
  assert.deepEqual(gapSentences(gap), {
    stopped: 'Night stopped at 21:04. Down for 1 min 12 s.',
    resumed: 'Resumed from the checkpoint: prepare, intake, flaky rerun, diagnose and witness kept. Repair next.',
  });
  assert.equal(gapSentences({ ...gap, completedStepIds: ['input'], nextStepIds: [] }).resumed, 'Resumed from the checkpoint.');
  assert.equal(gapSentences({ ...gap, completedStepIds: ['witness'], nextStepIds: ['report'] }).resumed, 'Resumed from the checkpoint: witness kept. Report next.');
});

test('checkStates: nothing run, rejected by anti-cheat, accepted', () => {
  const states = (inspections: Array<{ round: number; accepted: boolean; failed: string[] }>) => checkStates(inspections).map((c) => c.state);
  assert.deepEqual(states([]), ['pending', 'pending', 'pending', 'pending']);
  assert.deepEqual(states([{ round: 0, accepted: false, failed: ['anti-cheat'] }]), ['passed', 'passed', 'failed', 'pending']);
  assert.deepEqual(states([{ round: 0, accepted: false, failed: ['anti-cheat'] }, { round: 1, accepted: true, failed: [] }]), ['passed', 'passed', 'passed', 'passed']);
  assert.deepEqual(states([{ round: 0, accepted: false, failed: ['linux-witness'] }]), ['passed', 'passed', 'passed', 'failed']);
  assert.deepEqual(states([{ round: 0, accepted: false, failed: ['cluster-tests', 'full-suite'] }]), ['failed', 'failed', 'passed', 'pending']);
  const real = viewState(events).patients[0]?.clusters.find((c) => c.id === 'c-fc606f283872');
  assert.deepEqual(checkStates(real?.inspections ?? []).map((c) => c.label), ['Cluster tests', 'Full suite', 'Anti-cheat', 'Linux']);
});

test('morningSentence counts the fixes waiting and the clusters that need a person', () => {
  assert.equal(morningSentence(viewState(events).totals), '6 fixes are waiting for review as draft pull requests. 1 cluster needs a person.');
  assert.equal(morningSentence({ accepted: 1, needsPerson: 0 }), '1 fix is waiting for review as draft pull requests.');
  assert.equal(morningSentence({ accepted: 5, needsPerson: 2 }), '5 fixes are waiting for review as draft pull requests. 2 clusters need a person.');
});

function readNightText(): string {
  return events.map((e) => JSON.stringify(e)).join('\n');
}
