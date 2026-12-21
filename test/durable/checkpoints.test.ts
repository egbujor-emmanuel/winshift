import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import type { AgentWorkflowCheckpoint, AgentWorkflowStreamEvent } from '@future-agi/omega-core';
import { writeFileAtomic } from '../../src/durable/atomic-file.ts';
import {
  assertRunId,
  createCheckpointSaver,
  readCheckpoint,
  runStateDir,
} from '../../src/durable/checkpoints.ts';

const dirs: string[] = [];
after(() => {
  for (const dir of dirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'winshift-ckpt-'));
  dirs.push(dir);
  return dir;
}

function checkpoint(superstep: number, completed: string[], next: string[]): AgentWorkflowCheckpoint {
  return {
    id: `cp-${superstep}`,
    phase: 'after_superstep',
    superstep,
    createdAt: '2026-01-01T00:00:00.000Z',
    completedNodeIds: completed,
    scheduledNodeIds: [],
    matchedEdgeIds: [],
    nextNodeIds: next,
    state: { input: { clusterId: 'c1' } },
  };
}

function checkpointedEvent(cp: AgentWorkflowCheckpoint, workflowRunId = 'omega-run-1'): AgentWorkflowStreamEvent {
  return {
    kind: 'workflow.checkpointed',
    timestamp: '2026-01-01T00:00:00.000Z',
    workflowId: 'wf',
    workflowRunId,
    traceId: 't',
    checkpoint: cp,
  };
}

test('readCheckpoint returns undefined when nothing was saved', async () => {
  assert.equal(await readCheckpoint(tempDir(), 'none-yet'), undefined);
});

test('the saver writes checkpoint.json atomically and keeps a history line per checkpoint', async () => {
  const stateDir = tempDir();
  const save = createCheckpointSaver(stateDir);
  await save(checkpointedEvent(checkpoint(0, ['input'], ['reproduce'])));
  await save(checkpointedEvent(checkpoint(1, ['input', 'reproduce'], ['diagnose'])));
  const latest = await readCheckpoint(stateDir, 'omega-run-1');
  assert.equal(latest?.superstep, 1);
  assert.deepEqual(latest?.completedNodeIds, ['input', 'reproduce']);
  const dir = runStateDir(stateDir, 'omega-run-1');
  assert.equal(existsSync(join(dir, 'checkpoint.json.tmp')), false, 'the temp file is renamed away');
  const history = readFileSync(join(dir, 'checkpoints.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(history.map((h) => h.superstep), [0, 1]);
  assert.deepEqual(history[1].nextNodeIds, ['diagnose']);
});

test('the saver ignores other event kinds and checkpoint-less events', async () => {
  const stateDir = tempDir();
  const save = createCheckpointSaver(stateDir);
  const base = checkpointedEvent(checkpoint(0, [], []));
  await save({ ...base, kind: 'workflow.step.started' });
  await save({ ...base, kind: 'workflow.subgraph.checkpointed' });
  const { checkpoint: _omitted, ...withoutCheckpoint } = base;
  await save(withoutCheckpoint);
  assert.equal(existsSync(join(stateDir, 'omega-run-1')), false);
});

test('an explicit workflowRunId names the directory instead of the event id', async () => {
  const stateDir = tempDir();
  await createCheckpointSaver(stateDir, { workflowRunId: 'cluster-9' })(checkpointedEvent(checkpoint(2, ['a'], ['b'])));
  assert.equal((await readCheckpoint(stateDir, 'cluster-9'))?.superstep, 2);
  assert.equal(await readCheckpoint(stateDir, 'omega-run-1'), undefined);
});

test('a stale .tmp file is ignored by readCheckpoint and replaced by the next save', async () => {
  const stateDir = tempDir();
  const save = createCheckpointSaver(stateDir);
  await save(checkpointedEvent(checkpoint(0, ['input'], ['reproduce'])));
  const dir = runStateDir(stateDir, 'omega-run-1');
  writeFileSync(join(dir, 'checkpoint.json.tmp'), '{"checkpoint":{"id":"tor');
  assert.equal((await readCheckpoint(stateDir, 'omega-run-1'))?.superstep, 0);
  await save(checkpointedEvent(checkpoint(1, ['input', 'reproduce'], ['diagnose'])));
  assert.equal((await readCheckpoint(stateDir, 'omega-run-1'))?.superstep, 1);
  assert.equal(existsSync(join(dir, 'checkpoint.json.tmp')), false);
});

test('a corrupt or foreign checkpoint.json fails with a clear message', async () => {
  const stateDir = tempDir();
  const dir = runStateDir(stateDir, 'bad');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'checkpoint.json'), '{not json');
  await assert.rejects(readCheckpoint(stateDir, 'bad'), /is not valid JSON/);
  writeFileSync(join(dir, 'checkpoint.json'), JSON.stringify({ checkpoint: { id: 1 } }));
  await assert.rejects(readCheckpoint(stateDir, 'bad'), /does not hold a workflow checkpoint/);
  writeFileSync(join(dir, 'checkpoint.json'), 'null');
  await assert.rejects(readCheckpoint(stateDir, 'bad'), /does not hold a workflow checkpoint/);
});

test('run ids that could escape the state directory are rejected', () => {
  for (const bad of ['', '..', '../x', 'a/b', 'a\\b', '.hidden', 'a..b', 'with space']) {
    assert.throws(() => assertRunId(bad), /invalid workflow run id/, bad);
  }
  assert.doesNotThrow(() => assertRunId('winshift-owner.repo_42'));
});

test('writeFileAtomic retries EPERM, EBUSY and EACCES with backoff, then succeeds', async () => {
  const dir = tempDir();
  for (const code of ['EPERM', 'EBUSY', 'EACCES']) {
    const sleeps: number[] = [];
    let calls = 0;
    await writeFileAtomic(join(dir, `${code}.json`), '{}', {
      sleep: async (ms) => void sleeps.push(ms),
      rename: async (from, to) => {
        calls += 1;
        if (calls <= 5) {
          throw Object.assign(new Error('locked'), { code });
        }
        (await import('node:fs/promises')).rename(from, to);
      },
    });
    assert.equal(calls, 6, `${code}: five retries after the first attempt`);
    assert.deepEqual(sleeps, [20, 40, 60, 80, 100]);
  }
});

test('writeFileAtomic gives up after 5 retries and does not retry other errors', async () => {
  const dir = tempDir();
  let calls = 0;
  await assert.rejects(
    writeFileAtomic(join(dir, 'a.json'), '{}', {
      sleep: async () => {},
      rename: async () => {
        calls += 1;
        throw Object.assign(new Error('still locked'), { code: 'EBUSY' });
      },
    }),
    /still locked/,
  );
  assert.equal(calls, 6);
  calls = 0;
  await assert.rejects(
    writeFileAtomic(join(dir, 'b.json'), '{}', {
      rename: async () => {
        calls += 1;
        throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
      },
    }),
    /disk full/,
  );
  assert.equal(calls, 1);
});
