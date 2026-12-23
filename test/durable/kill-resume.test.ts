import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { FileOmegaDurableTaskJournalStore } from '@future-agi/omega-core';
import { readCheckpoint } from '../../src/durable/checkpoints.ts';
import { toolJournalPath } from '../../src/durable/journal.ts';
import { readJsonLines, startShiftChild, waitForEffect } from '../fixtures/child-process.ts';
import type { ChildExit, EffectLine } from '../fixtures/child-process.ts';
import { waitUntilGone } from '../night/world.ts';

const RUN_ID = 'cluster-1';
const START_TIMEOUT_MS = 90_000;
const roots: string[] = [];

after(() => {
  for (const root of roots) {
    rmSync(root, { recursive: true, force: true });
  }
});

function newRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'winshift-kill-'));
  roots.push(root);
  return root;
}

const effectsOf = (root: string): EffectLine[] => readJsonLines<EffectLine>(join(root, 'effects.jsonl'));
const countOf = (root: string, step: string): number => effectsOf(root).filter((line) => line.step === step).length;
const eventsOf = (root: string): Array<Record<string, unknown>> =>
  readJsonLines<Record<string, unknown>>(join(root, 'run', 'events.jsonl'));

/** Start a child whose `fix` tool hangs, wait until `fix` has started, then kill it hard. */
async function killDuringFix(root: string, env: Record<string, string> = {}): Promise<ChildExit> {
  const { child, exited } = startShiftChild('start', root, RUN_ID, { WINSHIFT_TEST_HANG_IN: 'fix', ...env });
  try {
    await waitForEffect(join(root, 'effects.jsonl'), 'fix', START_TIMEOUT_MS);
  } catch (error) {
    child.kill('SIGKILL');
    const result = await exited;
    throw new Error(`${(error as Error).message}\nchild stderr:\n${result.stderr}`);
  }
  // On Windows this is TerminateProcess: no exit handlers, no flush, no cleanup.
  child.kill('SIGKILL');
  const result = await exited;
  await waitUntilGone(child);
  return result;
}

function parseOutcome(result: ChildExit): Record<string, unknown> {
  assert.equal(result.code, 0, `resume child failed:\n${result.stderr}`);
  return JSON.parse(result.stdout.trim().split('\n').pop() ?? '') as Record<string, unknown>;
}

test('a run killed inside fix resumes: finished steps are not repeated, fix is recovered by the journal policy', async () => {
  const root = newRoot();
  const killed = await killDuringFix(root);
  assert.equal(killed.signal, 'SIGKILL', 'the first child must die from the kill, not exit by itself');
  assert.equal(killed.stdout, '', 'a killed child prints no outcome');

  const stateDir = join(root, 'state');
  const before = await readCheckpoint(stateDir, RUN_ID);
  assert.deepEqual(before?.completedNodeIds, ['input', 'reproduce', 'diagnose']);
  assert.deepEqual(before?.nextNodeIds, ['fix']);

  // The tool journal holds exactly the in-flight effect: `fix` was journaled as started and never finished.
  const journal = new FileOmegaDurableTaskJournalStore(toolJournalPath(join(root, 'journal')));
  const records = await journal.list();
  assert.deepEqual(records.filter((r) => r.status === 'started').length, 1);
  assert.deepEqual(records.filter((r) => r.status === 'succeeded').length, 2);

  const resumed = startShiftChild('resume', root, RUN_ID);
  const outcome = parseOutcome(await resumed.exited);
  assert.equal(outcome.kind, 'ran');
  assert.equal(outcome.status, 'succeeded');

  // Work that finished before the kill is not repeated.
  assert.equal(countOf(root, 'reproduce'), 1);
  assert.equal(countOf(root, 'diagnose'), 1);
  // Policy: `fix` is declared idempotent, so Omega's tool journal lets it run again after a crash.
  // It ran once in the killed process and once in the resumed one. (A non-idempotent tool is refused: see the next test.)
  const fixLines = effectsOf(root).filter((line) => line.step === 'fix');
  assert.equal(fixLines.length, 2);
  assert.notEqual(fixLines[0]?.pid, fixLines[1]?.pid);
  assert.equal(countOf(root, 'verify'), 1);

  const resumeEvent = eventsOf(root).find((event) => event.kind === 'resume.from_checkpoint');
  assert.ok(resumeEvent, 'events.jsonl must record resume.from_checkpoint');
  assert.deepEqual(resumeEvent.completedStepIds, ['input', 'reproduce', 'diagnose']);
  assert.deepEqual(resumeEvent.nextStepIds, ['fix']);
  const seqs = eventsOf(root).map((event) => event.seq as number);
  assert.deepEqual(seqs, seqs.map((_, index) => index + 1), 'seq keeps counting across the two processes');

  const finished = await readCheckpoint(stateDir, RUN_ID);
  assert.equal(finished?.phase, 'finished');
  for (const name of ['checkpoint.json', 'run.json']) {
    JSON.parse(readFileSync(join(stateDir, RUN_ID, name), 'utf8'));
  }
  for (const line of readFileSync(join(stateDir, RUN_ID, 'checkpoints.jsonl'), 'utf8').trim().split('\n')) {
    JSON.parse(line);
  }
});

test('a stale checkpoint.json.tmp from a kill during a checkpoint write is ignored on resume', async () => {
  const root = newRoot();
  const killed = await killDuringFix(root);
  assert.equal(killed.signal, 'SIGKILL');

  const stateDir = join(root, 'state');
  const good = await readCheckpoint(stateDir, RUN_ID);
  assert.deepEqual(good?.completedNodeIds, ['input', 'reproduce', 'diagnose']);
  // A torn write: the rename never happened, so only the .tmp file is damaged.
  writeFileSync(join(stateDir, RUN_ID, 'checkpoint.json.tmp'), '{"workflowRunId":"cluster-1","checkpoint":{"id":"tor');
  assert.deepEqual(await readCheckpoint(stateDir, RUN_ID), good);

  const outcome = parseOutcome(await startShiftChild('resume', root, RUN_ID).exited);
  assert.equal(outcome.status, 'succeeded');
  const resumeEvent = eventsOf(root).find((event) => event.kind === 'resume.from_checkpoint');
  assert.deepEqual(resumeEvent?.completedStepIds, good?.completedNodeIds);
  assert.equal(countOf(root, 'reproduce'), 1);
  assert.equal(countOf(root, 'diagnose'), 1);
  assert.equal((await readCheckpoint(stateDir, RUN_ID))?.phase, 'finished');
  JSON.parse(readFileSync(join(stateDir, RUN_ID, 'checkpoint.json'), 'utf8'));
});

test('a non-idempotent fix killed in flight is refused as indeterminate, never run twice', async () => {
  const root = newRoot();
  const env = { WINSHIFT_TEST_FIX_IDEMPOTENT: 'false' };
  const killed = await killDuringFix(root, env);
  assert.equal(killed.signal, 'SIGKILL');

  const outcome = parseOutcome(await startShiftChild('resume', root, RUN_ID, env).exited);
  assert.equal(outcome.status, 'failed');
  assert.match(String(outcome.error), /indeterminate/);
  assert.equal(countOf(root, 'fix'), 1, 'the journal refuses to repeat an effect it cannot prove finished');
  assert.equal(countOf(root, 'verify'), 0);
  assert.equal(countOf(root, 'reproduce'), 1);
});
