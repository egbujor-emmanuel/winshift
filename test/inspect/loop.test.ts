import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { FixResult } from '../../src/fix/fixer.ts';
import { findingsOf } from '../../src/inspect/inspector.ts';
import type { CheckResult, Inspection } from '../../src/inspect/inspector.ts';
import { repairCluster } from '../../src/inspect/loop.ts';

const patched = (n: number, session = 's'): FixResult => ({ status: 'patched', clusterId: 'c', branch: 'winshift/c', headSha: `head${n}`, sessionId: session, costMicros: 100, finalText: 'ok' });

function inspection(accepted: boolean, headSha: string): Inspection {
  const checks: CheckResult[] = [
    { name: 'cluster-tests', status: accepted ? 'passed' : 'failed', detail: accepted ? 'ok' : '1 still fails', problems: accepted ? [] : ['a.test.js: adds - boom'], evidence: [] },
    { name: 'linux-witness', status: accepted ? 'passed' : 'skipped', detail: 'x', problems: [], evidence: [] },
  ];
  return { accepted, headSha, checks, knockOnFixed: [], sonar: { status: 'skipped' } };
}

describe('repairCluster', () => {
  test('accepted on the first round: one fix, one inspection', async () => {
    const result = await repairCluster('c', async () => patched(0), async (head) => inspection(true, head));
    assert.equal(result.status, 'accepted');
    assert.equal(result.rounds, 1);
    assert.equal(result.headSha, 'head0');
    assert.equal(result.costMicros, 100);
  });

  test('a rejection resumes the session with the findings; accepted on round 2', async () => {
    const seen: unknown[][] = [];
    const result = await repairCluster(
      'c',
      async (round, findings, session, previous) => {
        seen.push([round, [...findings], session, previous]);
        return patched(round);
      },
      async (head) => inspection(head === 'head1', head),
    );
    assert.equal(result.status, 'accepted');
    assert.equal(result.rounds, 2);
    assert.equal(seen.length, 2);
    assert.deepEqual(seen[0], [0, [], undefined, undefined]);
    assert.equal(seen[1]?.[0], 1);
    assert.match(String((seen[1]?.[1] as string[])[0]), /cluster-tests: 1 still fails\na\.test\.js: adds - boom/);
    assert.deepEqual(seen[1]?.slice(2), ['s', 'head0']);
    assert.equal(result.costMicros, 200);
  });

  test('never accepted: needs-human after 2 rounds of feedback, three fixes in all', async () => {
    let fixes = 0;
    const result = await repairCluster('c', async (round) => (fixes++, patched(round)), async (head) => inspection(false, head));
    assert.equal(result.status, 'needs-human');
    assert.equal(fixes, 3);
    assert.equal(result.rounds, 3);
    assert.equal(result.inspections.length, 3);
    assert.equal(result.branch, 'winshift/c');
  });

  test('quota exhausted stops at once with the reset time', async () => {
    const quota = { line: 'quota exhausted; resets in 1h 6m (2026-12-21 20:10)', resetsAt: '2026-12-21 20:10', resetsIn: '1h 6m' };
    const result = await repairCluster('c', async () => ({ status: 'quota-exhausted', clusterId: 'c', quota, costMicros: 0 }), async (head) => inspection(true, head));
    assert.equal(result.status, 'quota-exhausted');
    assert.deepEqual(result.quota, quota);
    assert.equal(result.inspections.length, 0);
  });

  test('a failed or unchanged fixer is needs-human with the reason, whichever round', async () => {
    const failed = await repairCluster('c', async () => ({ status: 'failed', clusterId: 'c', step: 'worktree', detail: 'no room', costMicros: 0 }), async (head) => inspection(true, head));
    assert.ok(failed.status === 'needs-human' && /worktree: no room/.test(failed.detail));
    const unchanged = await repairCluster('c', async (round) => (round === 0 ? patched(0) : { status: 'no-change', clusterId: 'c', branch: 'b', finalText: '', costMicros: 0 }), async (head) => inspection(false, head));
    assert.ok(unchanged.status === 'needs-human' && /did not change anything/.test(unchanged.detail));
    assert.equal(unchanged.headSha, 'head0');
    const first = await repairCluster('c', async () => ({ status: 'no-change', clusterId: 'c', branch: 'b', finalText: '', costMicros: 0 }), async (head) => inspection(true, head));
    assert.match(first.detail, /without changing anything/);
  });

  test('events are logged when a log is given', async () => {
    const events: string[] = [];
    const log = { event: (kind: string) => (events.push(kind), { ts: '', seq: 0, kind }) };
    await repairCluster('c', async () => patched(0), async (head) => inspection(true, head), log);
    assert.deepEqual(events, ['repair.fix', 'repair.inspect', 'repair.end']);
  });
});

test('findingsOf lists only the failed checks, with their problems', () => {
  const findings = findingsOf(inspection(false, 'h'));
  assert.equal(findings.length, 1);
  assert.match(findings[0] ?? '', /^cluster-tests: 1 still fails\na\.test\.js/);
});
