import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { buildMinimalReport, readEvents, writeMinimalReport } from '../../src/report/minimal.ts';

const EVENTS = [
  { kind: 'night.start', seq: 1 },
  { kind: 'prepare.done', repo: 'o/r', sha: 'abc', seq: 2 },
  { kind: 'step.failed', repo: 'o/r', step: 'flaky', error: 'boom', seq: 3 },
  { kind: 'cluster.result', repo: 'o/r', clusterId: 'c1', status: 'rejected', costMicros: 5, seq: 4 },
  { kind: 'cluster.result', repo: 'o/r', clusterId: 'c1', status: 'accepted', costMicros: 7, sessionId: 's', seq: 5 },
  { kind: 'quota.sleep', seq: 6 },
];

test('buildMinimalReport keeps the last result per cluster, sums cost and lists the timeline', () => {
  const report = buildMinimalReport('2026-01-02', EVENTS);
  assert.equal(report.patients.length, 1);
  assert.equal(report.patients[0]?.sha, 'abc');
  assert.deepEqual(report.patients[0]?.clusters.map((c) => c.status), ['accepted']);
  assert.deepEqual(report.patients[0]?.failedSteps, [{ step: 'flaky', error: 'boom' }]);
  assert.equal(report.tirionCostMicros, 7);
  assert.deepEqual(report.timeline.map((e) => e.kind), ['night.start', 'step.failed', 'quota.sleep']);
});

test('writeMinimalReport skips a torn last line and readEvents names a missing file', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'winshift-report-'));
  try {
    await writeFile(join(dir, 'events.jsonl'), `${EVENTS.map((e) => JSON.stringify(e)).join('\n')}\n{"kind":"cl`);
    const file = await writeMinimalReport(dir, '2026-01-02');
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as { eventCount: number };
    assert.equal(parsed.eventCount, EVENTS.length);
    await assert.rejects(readEvents(join(dir, 'missing.jsonl')), /nothing to report/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
