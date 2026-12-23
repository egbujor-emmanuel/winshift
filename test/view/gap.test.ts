import assert from 'node:assert/strict';
import { test } from 'node:test';
import { viewState } from '../../src/view/state.js';
import { at } from './helpers.ts';

test('a silence followed by resume.night is one gap, with the steps from the checkpoint that follows', () => {
  const events = [
    at(0, 'night.start', { date: '2026-12-22', hours: 6 }),
    at(5, 'heartbeat', { phase: 'a/b intake' }),
    at(10, 'heartbeat', { phase: 'a/b intake' }),
    at(17, 'resume.night', { date: '2026-12-22' }),
    at(17, 'lock.takeover', { stalePid: 42 }),
    at(17, 'resume.from_checkpoint', { workflowRunId: 'w-1', completedStepIds: ['input', 'prepare'], nextStepIds: ['repair'] }),
    at(17, 'resume.from_checkpoint', { workflowRunId: 'w-2', completedStepIds: ['input'], nextStepIds: ['prepare'] }),
  ];
  const { gaps } = viewState(events);
  assert.equal(gaps.length, 1);
  const [gap] = gaps;
  assert.equal(gap?.from, events[2]?.ts);
  assert.equal(gap?.to, events[3]?.ts);
  assert.equal(gap?.resumedAt, events[3]?.ts);
  assert.deepEqual(gap?.completedStepIds, ['input', 'prepare']);
  assert.deepEqual(gap?.nextStepIds, ['repair']);
  assert.equal(gap?.checkpoints.length, 2, 'one checkpoint per patient workflow');
});

test('a 10-minute silence with no resume after it is not a gap', () => {
  const events = [at(0, 'night.start', { date: '2026-12-22', hours: 6 }), at(5, 'heartbeat', { phase: 'x' }), at(15, 'heartbeat', { phase: 'x' })];
  assert.deepEqual(viewState(events).gaps, []);
});

test('a resume.night that opens the log is not a gap, and a checkpoint after a heartbeat is not attached', () => {
  const first = viewState([at(0, 'resume.night', { date: '2026-12-22' })]);
  assert.deepEqual(first.gaps, []);
  const late = viewState([
    at(0, 'heartbeat', { phase: 'x' }),
    at(9, 'resume.night', {}),
    at(9, 'heartbeat', { phase: 'x' }),
    at(10, 'resume.from_checkpoint', { completedStepIds: ['a'], nextStepIds: ['b'] }),
  ]);
  assert.equal(late.gaps.length, 1);
  assert.deepEqual(late.gaps[0]?.completedStepIds, []);
});
