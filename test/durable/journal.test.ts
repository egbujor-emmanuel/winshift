import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { FileOmegaDurableTaskJournalStore } from '@future-agi/omega-core';
import {
  planRecovery,
  runSideEffects,
  sideEffectJournalPath,
  sideEffectKey,
} from '../../src/durable/journal.ts';
import type { SideEffectStep } from '../../src/durable/journal.ts';

const dirs: string[] = [];
after(() => {
  for (const dir of dirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'winshift-journal-'));
  dirs.push(dir);
  return dir;
}

const IDS = { taskId: 'night-1', epochId: 'e1', repo: 'acme/widgets', clusterId: 'c42' };

function countingSteps(calls: string[], failAt?: string): SideEffectStep[] {
  return ['push', 'dispatch', 'open-pr'].map((stepId) => ({
    stepId,
    handler: ({ idempotencyKey }) => {
      calls.push(`${stepId}|${idempotencyKey}`);
      if (stepId === failAt) {
        throw new Error(`${stepId} failed`);
      }
      return { result: { stepId } };
    },
  }));
}

test('sideEffectKey derives winshift:<repo>:<clusterId>:<stepId> and validates every part', () => {
  assert.equal(sideEffectKey('acme/widgets', 'c42', 'push'), 'winshift:acme/widgets:c42:push');
  for (const [repo, cluster, step] of [
    ['', 'c', 's'],
    ['a b', 'c', 's'],
    ['a/b', 'c:d', 's'],
    ['a/b', 'c', 's s'],
    ['a/b', '', 's'],
  ] as const) {
    assert.throws(() => sideEffectKey(repo, cluster, step), /invalid/);
  }
});

test('runSideEffects journals every step under its cluster-derived key and replays finished steps', async () => {
  const journalDir = tempDir();
  const calls: string[] = [];
  const first = await runSideEffects({ journalDir, ...IDS, steps: countingSteps(calls) });
  assert.equal(first.status, 'succeeded');
  assert.deepEqual(calls, [
    'push|winshift:acme/widgets:c42:push',
    'dispatch|winshift:acme/widgets:c42:dispatch',
    'open-pr|winshift:acme/widgets:c42:open-pr',
  ]);
  const again = await runSideEffects({ journalDir, ...IDS, steps: countingSteps(calls) });
  assert.equal(again.status, 'succeeded');
  assert.equal(calls.length, 3, 'a finished cluster is never processed twice');
  assert.ok(again.steps.every((step) => step.replayed));
  const records = await new FileOmegaDurableTaskJournalStore(sideEffectJournalPath(journalDir)).list();
  assert.deepEqual(records.map((r) => r.idempotencyKey).sort(), [
    'winshift:acme/widgets:c42:dispatch',
    'winshift:acme/widgets:c42:open-pr',
    'winshift:acme/widgets:c42:push',
  ]);
});

test('a failing step stops the epoch and later steps do not run', async () => {
  const journalDir = tempDir();
  const calls: string[] = [];
  const receipt = await runSideEffects({ journalDir, ...IDS, steps: countingSteps(calls, 'dispatch') });
  assert.equal(receipt.status, 'failed');
  assert.equal(calls.length, 2);
  const plan = await planRecovery({ journalDir, taskId: IDS.taskId, epochId: IDS.epochId });
  assert.equal(plan.decision, 'terminal');
});

test('planRecovery on an empty journal says start; after success it says terminal and carries the receipt', async () => {
  const journalDir = tempDir();
  const empty = await planRecovery({ journalDir, taskId: 'night-1', epochId: 'e1' });
  assert.equal(empty.decision, 'start');
  await runSideEffects({ journalDir, ...IDS, steps: countingSteps([]) });
  const done = await planRecovery({
    journalDir,
    taskId: IDS.taskId,
    epochId: IDS.epochId,
    expectedStepIds: ['push', 'dispatch', 'open-pr'],
  });
  assert.equal(done.decision, 'terminal');
  assert.equal(done.recoveryStatus, 'ready');
  assert.equal((done.receipt as { status: string }).status, 'succeeded');
  assert.doesNotThrow(() => JSON.stringify(done));
});

test('a step left started by a dead process needs review once stale, and resumes while fresh', async () => {
  const journalDir = tempDir();
  const store = new FileOmegaDurableTaskJournalStore(sideEffectJournalPath(journalDir));
  await store.save({
    taskId: IDS.taskId,
    epochId: IDS.epochId,
    stepId: 'push',
    idempotencyKey: sideEffectKey(IDS.repo, IDS.clusterId, 'push'),
    stepKind: 'activity',
    status: 'started',
  });
  const fresh = await planRecovery({ journalDir, taskId: IDS.taskId, epochId: IDS.epochId, expectedStepIds: ['push'] });
  assert.equal(fresh.decision, 'resume');
  const stale = await planRecovery({
    journalDir,
    taskId: IDS.taskId,
    epochId: IDS.epochId,
    expectedStepIds: ['push'],
    staleAfterMs: 0,
  });
  assert.equal(stale.decision, 'needs_review');
  assert.deepEqual(stale.unsafeStartedStepIds, ['push']);
});

test('bad input is rejected with a clear message', async () => {
  const journalDir = tempDir();
  await assert.rejects(runSideEffects({ journalDir, ...IDS, steps: [] }), /at least one step/);
  const step = countingSteps([])[0] as SideEffectStep;
  await assert.rejects(runSideEffects({ journalDir, ...IDS, steps: [step, step] }), /duplicate side-effect step id/);
  await assert.rejects(runSideEffects({ journalDir: '', ...IDS, steps: [step] }), /journalDir must be a non-empty string/);
  await assert.rejects(runSideEffects({ journalDir, ...IDS, taskId: ' ', steps: [step] }), /taskId must be/);
  await assert.rejects(runSideEffects({ journalDir, ...IDS, repo: 'bad repo', steps: [step] }), /invalid repo/);
  await assert.rejects(planRecovery({ journalDir, taskId: 'x', epochId: '' }), /epochId must be/);
});
