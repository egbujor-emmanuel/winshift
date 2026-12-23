import assert from 'node:assert/strict';
import { test } from 'node:test';
import { describe as describeEvent } from '../../src/view/state.js';
import { at } from './helpers.ts';

const KINDS = `night.start night.end night.stop_requested patient.start patient.done patient.skipped shift.start prepare.done
prepare.partial_clone_removed intake.done intake.byproducts_excluded install.unlocked flaky.done clusters.found
witness.done repair.fix repair.inspect repair.end cluster.result cluster.fixed_upstream pr.opened pr.conflict pr.rechecked
pr.tidied sonar.gate step.done step.failed step.replayed heartbeat quota.sleep net.retry disk.low lock.takeover
resume.night resume.from_checkpoint resume.already_finished watch.round watch.round_done watch.retry watch.unchanged
watch.new_failures watch.fixed_upstream watch.patient_recovered watch.patient_still_failing workflow.started
workflow.finished workflow.superstep.started workflow.step.started workflow.step.finished workflow.checkpointed`.split(/\s+/);

test('every kind in use has a sentence, even with no fields, and never prints undefined or NaN', () => {
  assert.equal(KINDS.length, 50);
  for (const kind of KINDS) {
    const text = describeEvent(at(0, kind));
    assert.match(text, /\S/, kind);
    assert.doesNotMatch(text, /undefined|NaN|\[object/, kind);
    assert.notEqual(text, kind, `${kind} has its own sentence`);
  }
});

test('sentences carry the facts of the event', () => {
  assert.equal(describeEvent(at(0, 'pr.opened', { repo: 'a/b', number: 3, clusterId: 'c-1', created: true })), 'a/b: draft PR #3 created for cluster c-1.');
  assert.match(describeEvent(at(0, 'intake.done', { repo: 'a/b', status: 'completed', total: 5, passed: 1, failed: 4, skipped: 0 })), /5 tests, 1 passed, 4 failed, 0 skipped/);
  assert.match(describeEvent(at(0, 'repair.inspect', { clusterId: 'c-1', round: 0, accepted: false, failed: ['anti-cheat'] })), /rejected \(anti-cheat\)/);
  assert.match(describeEvent(at(0, 'resume.from_checkpoint', { completedStepIds: ['input'], nextStepIds: ['repair'] })), /input done, next repair/);
});

test('a test name with markup survives as plain text', () => {
  const name = '<img src=x onerror=alert(1)>';
  assert.ok(describeEvent(at(0, 'cluster.result', { clusterId: 'c-1', cls: 'OTHER', status: 'accepted', evidence: name })).includes(name));
  assert.ok(describeEvent(at(0, 'cluster.result', { clusterId: 'c-1', cls: 'OTHER', status: 'accepted', evidence: '', tests: [name] })).includes(name));
  assert.ok(describeEvent(at(0, 'flaky.done', { repo: 'a/b', failures: 1, deterministic: 0, flaky: 1, flakyTests: [name] })).includes(name));
  assert.ok(describeEvent(at(0, 'step.failed', { repo: 'a/b', step: 'x', error: name })).includes(name));
});

test('an unknown kind falls back to its name and scalar fields; long text is cut; prototype names are unknown kinds', () => {
  assert.equal(describeEvent(at(0, 'brand.new', { a: 1, b: 'two', c: { nested: true }, d: ['x'] })), 'brand.new a=1 b=two');
  assert.ok(describeEvent(at(0, 'step.failed', { repo: 'a/b', step: 's', error: 'x'.repeat(1000) })).length <= 240);
  assert.equal(describeEvent(at(0, 'constructor')), 'constructor');
  assert.equal(describeEvent({ kind: null as never }), 'event');
});
