import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import { FileOmegaDurableTaskJournalStore } from '@future-agi/omega-core';
import { sideEffectJournalPath } from '../../src/durable/journal.ts';
import type { ClassifiedFailure, IntakeResult } from '../../src/intake/run.ts';
import { pushWitnessBranch } from '../../src/witness/branch.ts';
import { createGithubClient } from '../../src/witness/github.ts';
import { prepareWitness, runWitness, witnessKey } from '../../src/witness/witness.ts';
import type { WitnessInput } from '../../src/witness/witness.ts';
import { makeRepos } from './repo.ts';
import type { TestRepos } from './repo.ts';
import { startFakeGithub, startServer, sendJson } from './server.ts';
import type { FakeGithub } from './server.ts';
import { buildZip } from './zip-builder.ts';

const UPSTREAM = 'upstream-owner/widgets';
const WORKFLOW = 'name: test\n';
const cleanups: (() => Promise<void>)[] = [];
after(async () => {
  for (const cleanup of cleanups) await cleanup();
});

function failure(title: string): ClassifiedFailure {
  return { file: 'test/a.test.js', title, message: 'm', classification: { cls: 'OTHER', rule: 'none', evidence: '' } } as unknown as ClassifiedFailure;
}

const EVIDENCE = { stdoutPath: 'o', stderrPath: 'e' };
const WINDOWS: IntakeResult = { status: 'completed', runner: 'node-test', packageManager: 'npm', exitCode: 1, durationMs: 1, totals: { total: 4, passed: 2, failed: 2, skipped: 0 }, failures: [failure('one'), failure('two')], evidence: EVIDENCE };
const LINUX = { status: 'completed', runner: 'node-test', totals: { total: 4, passed: 3, failed: 1, skipped: 0 }, failures: [{ file: 'test/a.test.js', title: 'two', message: 'm' }] };

async function world(): Promise<{ repos: TestRepos; fake: FakeGithub; journalDir: string; input: WitnessInput }> {
  const repos = await makeRepos();
  cleanups.push(repos.cleanup);
  const journalDir = await mkdtemp(join(tmpdir(), 'winshift-wjournal-'));
  cleanups.push(() => rm(journalDir, { recursive: true, force: true }));
  const scratch = await makeRepos();
  cleanups.push(scratch.cleanup);
  const pushed = await pushWitnessBranch({ fullName: 'bot/widgets' }, repos.sha, { repoDir: repos.patient, workflow: WORKFLOW, pushUrl: scratch.remote });
  assert.ok(pushed.ok);
  const zip = buildZip([{ name: 'witness.json', data: Buffer.from(JSON.stringify(LINUX)) }]);
  const fake = await startFakeGithub({ runStatuses: ['queued', 'completed'], artifactZip: zip });
  cleanups.push(() => fake.server.close());
  fake.state.headSha = pushed.ok ? pushed.headSha : '';
  const client = createGithubClient({ token: 'tok', baseUrl: fake.server.url });
  const input: WitnessInput = { upstream: UPSTREAM, sha: repos.sha, repoDir: repos.patient, journalDir, client, workflow: WORKFLOW, windows: WINDOWS, pushUrl: repos.remote, fork: { sleep: async () => undefined, pollMs: 1 }, wait: { sleep: async () => undefined } };
  return { repos, fake, journalDir, input };
}

describe('runWitness', () => {
  test('forks, pushes, waits for the Linux run and labels the Windows failures', async () => {
    const { fake, input, repos } = await world();
    const report = await runWitness(input);
    assert.equal(report.status, 'compared', JSON.stringify(report));
    if (report.status !== 'compared') return;
    assert.equal(report.branch, `winshift/witness/${repos.sha.slice(0, 7)}`);
    assert.equal(report.runId, 77);
    assert.equal(report.comparison.status, 'compared');
    if (report.comparison.status !== 'compared') return;
    assert.deepEqual(report.comparison.counts, { 'windows-only': 1, 'fails-everywhere': 1, 'not-run-on-linux': 0 });
    assert.deepEqual(report.comparison.failures.map((item) => [item.failure.title, item.label]), [['one', 'windows-only'], ['two', 'fails-everywhere']]);
    assert.equal(fake.server.seen.filter((seen) => seen.method === 'POST').length, 1);
    assert.equal(fake.state.actionsEnabled, true);
  });

  test('every side effect is journaled under winshift:witness:<upstream>:<sha>:<step>', async () => {
    const { input, journalDir, repos } = await world();
    await runWitness(input);
    const records = await new FileOmegaDurableTaskJournalStore(sideEffectJournalPath(journalDir)).list();
    assert.deepEqual(records.map((record) => record.idempotencyKey).sort(), ['actions', 'fork', 'push'].map((step) => `winshift:witness:${UPSTREAM}:${repos.sha}:${step}`).sort());
    assert.ok(records.every((record) => record.status === 'succeeded'));
  });

  test('a second run replays the journal: no fork, no Actions change, no push', async () => {
    const { fake, input, repos } = await world();
    await runWitness(input);
    const writes = (): string[] => fake.server.seen.filter((seen) => seen.method !== 'GET').map((seen) => `${seen.method} ${seen.url}`);
    const before = writes();
    const refsBefore = await import('../../src/witness/git.ts').then(({ git }) => git(['for-each-ref'], { cwd: repos.remote }));
    const again = await runWitness(input);
    assert.equal(again.status, 'compared');
    assert.deepEqual(writes(), before);
    const refsAfter = await import('../../src/witness/git.ts').then(({ git }) => git(['for-each-ref'], { cwd: repos.remote }));
    assert.equal(refsAfter, refsBefore);
  });

  test('a failing step is a failed report that names the step', async () => {
    const { input } = await world();
    const server = await startServer((_request, response) => sendJson(response, 500, { message: 'boom' }));
    cleanups.push(() => server.close());
    const report = await runWitness({ ...input, client: createGithubClient({ token: 'tok', baseUrl: server.url }) });
    assert.equal(report.status, 'failed');
    assert.match(report.status === 'failed' ? `${report.step}: ${report.detail}` : '', /fork: user: http: HTTP 500: boom/);
  });

  test('a push failure stops after the fork and Actions steps', async () => {
    const { input } = await world();
    const prepared = await prepareWitness({ ...input, pushUrl: `${input.repoDir}-missing` });
    assert.equal(prepared.ok, false);
    assert.equal(prepared.ok ? '' : prepared.step, 'push');
  });

  test('a run that never completes is a failed report at the await step', async () => {
    const { input } = await world();
    const stuck = await startFakeGithub({ runStatuses: ['in_progress'] });
    cleanups.push(() => stuck.server.close());
    let clock = 0;
    const report = await runWitness({ ...input, client: createGithubClient({ token: 'tok', baseUrl: stuck.server.url }), wait: { deadlineMs: 1000, now: () => clock, sleep: async (ms) => void (clock += ms) } });
    assert.equal(report.status, 'failed');
    assert.equal(report.status === 'failed' ? report.step : '', 'await');
  });

  test('a run with no artifact compares as not-run-on-linux', async () => {
    const { input, fake } = await world();
    const bare = await startFakeGithub({ runStatuses: ['completed'] });
    cleanups.push(() => bare.server.close());
    bare.state.headSha = fake.state.headSha;
    const report = await runWitness({ ...input, client: createGithubClient({ token: 'tok', baseUrl: bare.server.url }) });
    assert.equal(report.status, 'compared');
    if (report.status !== 'compared' || report.comparison.status !== 'compared') return;
    assert.equal(report.comparison.counts['not-run-on-linux'], 2);
    assert.equal(report.comparison.linuxStatus, 'witness-error');
  });

  test('bad input is refused before any side effect', async () => {
    const { input, fake } = await world();
    await assert.rejects(runWitness({ ...input, sha: 'abc' }), /full 40-character/);
    await assert.rejects(runWitness({ ...input, upstream: 'nope' }), /invalid repository name/);
    assert.equal(fake.server.seen.length, 0);
  });

  test('witnessKey validates every part', () => {
    const sha = 'a'.repeat(40);
    assert.equal(witnessKey(UPSTREAM, sha, 'push'), `winshift:witness:${UPSTREAM}:${sha}:push`);
    assert.throws(() => witnessKey('x', sha, 'push'), /invalid repository name/);
    assert.throws(() => witnessKey(UPSTREAM, 'abc', 'push'), /full 40-character/);
    assert.throws(() => witnessKey(UPSTREAM, sha, 'a b'), /invalid step id/);
  });
});
