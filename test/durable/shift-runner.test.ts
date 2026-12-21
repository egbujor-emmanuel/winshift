import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { AgentWorkflowRunner } from '@future-agi/omega-core';
import { readCheckpoint, runStateDir } from '../../src/durable/checkpoints.ts';
import { assertDurableJournal, createShiftRunner } from '../../src/durable/shift-runner.ts';
import { createRunLog } from '../../src/log/events.ts';
import { readJsonLines } from '../fixtures/child-process.ts';
import { createFixtureTools, createFixtureWorkflow } from '../fixtures/shift-workflow.ts';

const dirs: string[] = [];
after(() => {
  for (const dir of dirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'winshift-runner-'));
  dirs.push(root);
  const effectsFile = join(root, 'effects.jsonl');
  const options = {
    stateDir: join(root, 'state'),
    journalDir: join(root, 'journal'),
    log: createRunLog(join(root, 'run')),
    tools: createFixtureTools({ effectsFile }),
  };
  const events = () => readJsonLines<Record<string, unknown>>(join(root, 'run', 'events.jsonl'));
  return { root, options, effectsFile, events };
}

test('start runs the workflow, checkpoints every step and logs each Omega event kind', async () => {
  const { options, effectsFile, events } = setup();
  const runner = createShiftRunner(options);
  const outcome = await runner.start(createFixtureWorkflow(), { clusterId: 'c1' }, 'cluster-1');
  assert.equal(outcome.kind, 'ran');
  assert.equal(outcome.kind === 'ran' && outcome.run.status, 'succeeded');
  const steps = readJsonLines<{ step: string }>(effectsFile).map((line) => line.step);
  assert.deepEqual(steps, ['reproduce', 'diagnose', 'fix', 'verify']);
  const kinds = new Set(events().map((event) => event.kind));
  for (const kind of ['shift.start', 'workflow.started', 'workflow.step.started', 'workflow.step.finished', 'workflow.checkpointed', 'workflow.finished']) {
    assert.ok(kinds.has(kind), `${kind} is logged`);
  }
  const final = await readCheckpoint(options.stateDir, 'cluster-1');
  assert.equal(final?.phase, 'finished');
  const history = readFileSync(join(runStateDir(options.stateDir, 'cluster-1'), 'checkpoints.jsonl'), 'utf8').trim().split('\n');
  assert.ok(history.length >= 6);
});

test('start refuses a run id that already has a checkpoint, and resume of a finished run runs nothing', async () => {
  const { options, effectsFile, events } = setup();
  const runner = createShiftRunner(options);
  await runner.start(createFixtureWorkflow(), { clusterId: 'c1' }, 'cluster-1');
  await assert.rejects(runner.start(createFixtureWorkflow(), { clusterId: 'c1' }, 'cluster-1'), /already has a checkpoint/);
  const outcome = await runner.resume('cluster-1');
  assert.equal(outcome.kind, 'already_finished');
  assert.equal(readJsonLines(effectsFile).length, 4, 'a finished cluster is never processed twice');
  assert.ok(events().some((event) => event.kind === 'resume.already_finished'));
});

test('resume continues a failed run from its checkpoint without repeating finished steps', async () => {
  const { options, effectsFile, events } = setup();
  const failing = createShiftRunner({ ...options, tools: createFixtureTools({ effectsFile, failIn: 'verify' }) });
  const failed = await failing.start(createFixtureWorkflow(), { clusterId: 'c1' }, 'cluster-1');
  assert.equal(failed.kind === 'ran' && failed.run.status, 'failed');
  assert.equal((await readCheckpoint(options.stateDir, 'cluster-1'))?.phase, 'failed');

  const outcome = await createShiftRunner(options).resume('cluster-1');
  assert.equal(outcome.kind === 'ran' && outcome.run.status, 'succeeded');
  const steps = readJsonLines<{ step: string }>(effectsFile).map((line) => line.step);
  assert.deepEqual(steps, ['reproduce', 'diagnose', 'fix', 'verify', 'verify']);
  const resumeEvent = events().find((event) => event.kind === 'resume.from_checkpoint');
  assert.equal(resumeEvent?.phase, 'failed');
  assert.deepEqual(resumeEvent?.completedStepIds, ['input', 'reproduce', 'diagnose', 'fix']);
  assert.equal((await readCheckpoint(options.stateDir, 'cluster-1'))?.phase, 'finished');
});

test('resume without a checkpoint or without a run record fails clearly', async () => {
  const { options } = setup();
  const runner = createShiftRunner(options);
  await assert.rejects(runner.resume('ghost'), /has no checkpoint .* nothing to resume/);
  const dir = runStateDir(options.stateDir, 'half');
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, 'checkpoint.json'),
    JSON.stringify({
      checkpoint: { id: 'x', phase: 'after_superstep', superstep: 0, completedNodeIds: ['input'], nextNodeIds: ['reproduce'], state: {} },
    }),
  );
  await assert.rejects(runner.resume('half'), /run record .* is missing/);
  writeFileSync(join(dir, 'run.json'), '{"workflow":{"id":1}}');
  await assert.rejects(runner.resume('half'), /does not hold a workflow and its input/);
  writeFileSync(join(dir, 'run.json'), 'not json');
  await assert.rejects(runner.resume('half'), /cannot be read/);
});

test('invalid options and run ids are rejected', async () => {
  const { options } = setup();
  assert.throws(() => createShiftRunner({ ...options, stateDir: '' }), /stateDir must be a non-empty string/);
  assert.throws(() => createShiftRunner({ ...options, journalDir: ' ' }), /journalDir must be a non-empty string/);
  const runner = createShiftRunner(options);
  await assert.rejects(runner.start(createFixtureWorkflow(), {}, '../escape'), /invalid workflow run id/);
  await assert.rejects(runner.resume('a/b'), /invalid workflow run id/);
});

test('a runner with no tool journal is refused; one with a journal is accepted', () => {
  assert.throws(() => assertDurableJournal(new AgentWorkflowRunner({ journal: false })), /without a durable tool journal/);
  assert.doesNotThrow(() =>
    assertDurableJournal(new AgentWorkflowRunner({ journal: { store: { save() {} }, runId: 'r' } })),
  );
});
