import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { after, describe, test } from 'node:test';
import type { Cluster } from '../../src/diagnose/cluster.ts';
import { RETRY_WAITS_MS } from '../../src/fix/backoff.ts';
import type { Backoff } from '../../src/fix/backoff.ts';
import { runFixer } from '../../src/fix/fixer.ts';
import type { FixerInput } from '../../src/fix/fixer.ts';
import { ensureWorktree } from '../../src/fix/worktree.ts';
import { git } from '../../src/witness/git.ts';
import { commitFile, makeRepos } from '../witness/repo.ts';
import type { TestRepos } from '../witness/repo.ts';
import { QUOTA_LINE, failResult, fakeTirion, okResult } from './fake.ts';
import type { FakeStep, FakeTirion } from './fake.ts';

const cleanups: (() => Promise<void>)[] = [];
after(async () => {
  for (const cleanup of cleanups) await cleanup();
});

const CLUSTER: Cluster = {
  id: 'c-0123456789ab',
  cls: 'PATH_SEPARATOR',
  evidence: 'a\\b',
  failures: [{ file: 'a.test.js', title: 'joins', message: 'm', classification: { cls: 'PATH_SEPARATOR', rule: 'r', evidence: 'a\\b' } }],
  knockOn: [],
  files: ['a.test.js'],
};

interface Setup {
  repos: TestRepos;
  fake: FakeTirion;
  input: FixerInput;
  scratch: string;
}

async function setup(steps: FakeStep[]): Promise<Setup> {
  const repos = await makeRepos();
  const fake = await fakeTirion(steps);
  const scratch = await mkdtemp(join(tmpdir(), 'winshift-fixer-'));
  cleanups.push(repos.cleanup, fake.cleanup, () => rm(scratch, { recursive: true, force: true }));
  const input: FixerInput = { repo: 'acme/widgets', repoDir: repos.patient, worktreeDir: join(scratch, 'wt'), sha: repos.sha, cluster: CLUSTER, journalDir: join(scratch, 'journal'), timeoutSeconds: 30, env: fake.env };
  return { repos, fake, input, scratch };
}

describe('runFixer', () => {
  test('a good run commits the change on winshift/<cluster-id> in a worktree, and journals it under the :fix key', async () => {
    const { fake, input, repos } = await setup([{ write: { 'src.txt': 'fixed\n' }, result: okResult('s-1', 'changed src.txt') }]);
    const result = await runFixer(input);
    assert.equal(result.status, 'patched', JSON.stringify(result));
    assert.ok(result.status === 'patched');
    assert.equal(result.branch, `winshift/${CLUSTER.id}`);
    assert.equal(result.sessionId, 's-1');
    assert.equal(result.costMicros, 1500);
    assert.equal(result.finalText, 'changed src.txt');
    assert.notEqual(result.headSha, repos.sha);
    assert.equal(await git(['rev-parse', `${result.branch}~1`], { cwd: repos.patient }), repos.sha, 'the branch starts at the patient commit');
    const [call] = await fake.calls();
    assert.equal(basename(call?.cwd ?? ''), 'wt', 'Tirion runs with the worktree as its cwd');
    assert.ok(call?.argv.includes('result-json') && call.argv.includes('auto-approve-ask') && call.argv.includes('workspace'));
    const journal = await readFile(join(input.journalDir, 'side-effects.json'), 'utf8');
    assert.ok(journal.includes(`winshift:acme/widgets:${CLUSTER.id}:fix`));
    assert.equal(await readFile(join(input.worktreeDir, 'src.txt'), 'utf8'), 'fixed\n');
  });

  test('a re-run replays the journal: Tirion is not run twice, the worktree is reused', async () => {
    const { fake, input } = await setup([{ write: { 'src.txt': 'x\n' }, result: okResult('s-1') }]);
    const first = await runFixer(input);
    const second = await runFixer(input);
    assert.ok(first.status === 'patched' && second.status === 'patched');
    assert.equal(second.headSha, first.headSha, 'the same branch head, no second commit');
    assert.equal((await fake.calls()).length, 1);
  });

  test('a stream failure is retried once in a fresh session with a handoff, never with --resume, and keeps the cut-off session id', async () => {
    const { fake, input } = await setup([
      { write: { 'partial.txt': 'half\n' }, stderr: 'error: provider stream failed', result: failResult('s-9'), exit: 1 },
      { write: { 'src.txt': 'ok\n' }, result: okResult('s-10') },
    ]);
    const backoff: Backoff = { ...stubClock(0, 6 * 60 * MINUTE).backoff, waitsMs: [1, 1, 1, 1] };
    const result = await runFixer({ ...input, backoff });
    assert.equal(result.status, 'patched', JSON.stringify(result));
    assert.equal(result.costMicros, 2000);
    const calls = await fake.calls();
    assert.equal(calls.length, 2);
    assert.ok(!calls[0]?.argv.includes('--resume') && !calls[1]?.argv.includes('--resume'), 'no call resumes');
    const [original, retry] = [calls[0]?.argv[calls[0].argv.indexOf('--prompt') + 1] ?? '', calls[1]?.argv[calls[1].argv.indexOf('--prompt') + 1] ?? ''];
    assert.ok(retry.startsWith(original), 'the retry prompt starts with the original fix prompt');
    assert.match(retry, /cut off/);
    assert.match(retry, /partial\.txt/, 'the handoff carries git diff --stat of the partial edits');
    assert.ok(result.status === 'patched');
    assert.equal(result.sessionId, 's-10');
    assert.equal(result.cutOffSession, 's-9');
    const journal = await readFile(join(input.journalDir, 'side-effects.json'), 'utf8');
    assert.ok(journal.includes('s-9'), 'the old session id is in the journal record');
  });

  test('a non-zero exit with a session id is retried once; a second failure ends as failed, not a third run', async () => {
    const { fake, input } = await setup([{ result: failResult('s-2', 2), exit: 2 }]);
    const result = await runFixer(input);
    assert.ok(result.status === 'failed' && /exit 2/.test(result.detail), JSON.stringify(result));
    assert.equal((await fake.calls()).length, 2);
  });

  test('a failure with no session id cannot be resumed and is not retried', async () => {
    const { fake, input } = await setup([{ stdout: 'nonsense', exit: 3 }]);
    const result = await runFixer(input);
    assert.equal(result.status, 'failed');
    assert.equal((await fake.calls()).length, 1);
  });

  test('quota exhausted is a typed result with the reset time as printed, and is not retried', async () => {
    const { fake, input } = await setup([{ stderr: QUOTA_LINE, result: failResult('s-3'), exit: 1 }]);
    const result = await runFixer(input);
    assert.ok(result.status === 'quota-exhausted');
    assert.equal(result.quota.resetsAt, '2026-12-21 20:10');
    assert.equal(result.quota.resetsIn, '1h 6m');
    assert.equal(result.sessionId, 's-3');
    assert.equal((await fake.calls()).length, 1);
  });

  test('a clean run that changes nothing is no-change', async () => {
    const { input } = await setup([{ result: okResult('s-4') }]);
    assert.equal((await runFixer(input)).status, 'no-change');
  });

  test('a missing Tirion binary and a bad patient commit are failed results', async () => {
    const { input } = await setup([{ result: okResult('s') }]);
    const noBinary = await runFixer({ ...input, env: { ...input.env, WINSHIFT_TIRION: join(input.worktreeDir, 'nope.exe') } });
    assert.ok(noBinary.status === 'failed' && noBinary.step === 'binary');
    const badSha = await runFixer({ ...input, sha: 'f'.repeat(40) });
    assert.ok(badSha.status === 'failed' && badSha.step === 'worktree');
    const noFindings = await runFixer({ ...input, round: 1 });
    assert.ok(noFindings.status === 'failed' && noFindings.step === 'input');
  });

  test('a feedback round resumes the session with the findings and commits on the same branch', async () => {
    const { fake, input } = await setup([{ write: { 'src.txt': 'one\n' }, result: okResult('s-5') }, { write: { 'src.txt': 'two\n' }, result: okResult('s-5') }]);
    const first = await runFixer(input);
    assert.ok(first.status === 'patched');
    const second = await runFixer({ ...input, round: 1, findings: ['cluster-tests: still failing'], resumeSession: 's-5', previousHead: first.headSha });
    assert.ok(second.status === 'patched', JSON.stringify(second));
    assert.equal(second.branch, first.branch);
    assert.notEqual(second.headSha, first.headSha);
    const calls = await fake.calls();
    assert.deepEqual(calls[1]?.argv.slice(0, 2), ['--resume', 's-5']);
    assert.ok(calls[1]?.argv.some((arg) => arg.includes('still failing')));
  });
});

const MINUTE = 60_000;
const CUT_OFF: FakeStep[] = [1, 2, 3, 4, 5].map((n) => ({ stderr: 'error: provider stream failed', result: failResult(`s-${n}`), exit: 1 }));

function stubClock(start: number, stopAt: number): { backoff: Backoff; slept: () => number } {
  let now = start;
  const clock = { now: () => now, sleep: async (ms: number) => void (now += ms) };
  return { backoff: { clock, stopAt, waitsMs: RETRY_WAITS_MS }, slept: () => now - start };
}

describe('runFixer rate-limit backoff', () => {
  test('2 cut-offs then success: accepted after waits of 10 and 10 minutes, never with --resume', async () => {
    const { fake, input } = await setup([CUT_OFF[0] as FakeStep, CUT_OFF[1] as FakeStep, { write: { 'src.txt': 'ok\n' }, result: okResult('s-9') }]);
    const clock = stubClock(0, 6 * 60 * MINUTE);
    const result = await runFixer({ ...input, backoff: clock.backoff });
    assert.equal(result.status, 'patched', JSON.stringify(result));
    assert.equal(clock.slept(), 20 * MINUTE);
    assert.equal(result.rateLimitRetries, 2);
    assert.deepEqual(result.cutOffSessions, ['s-1', 's-2']);
    const calls = await fake.calls();
    assert.equal(calls.length, 3);
    assert.ok(calls.every((call) => !call.argv.includes('--resume')));
  });

  test('5 cut-offs: deferred after 4 retries, with all waits 10, 10, 20, 20 minutes', async () => {
    const { fake, input } = await setup(CUT_OFF);
    const clock = stubClock(0, 6 * 60 * MINUTE);
    const result = await runFixer({ ...input, backoff: clock.backoff });
    assert.ok(result.status === 'deferred', JSON.stringify(result));
    assert.equal(result.rateLimitRetries, 4);
    assert.equal(result.cutOffSessions?.length, 5);
    assert.match(result.detail, /rate-limited, retry next night/);
    assert.equal(clock.slept(), 60 * MINUTE);
    assert.equal((await fake.calls()).length, 5);
  });

  test('a stop time 15 minutes away: deferred when the second wait would pass it, with no further Tirion call', async () => {
    const { fake, input } = await setup(CUT_OFF);
    const clock = stubClock(0, 15 * MINUTE);
    const result = await runFixer({ ...input, backoff: clock.backoff });
    assert.ok(result.status === 'deferred', JSON.stringify(result));
    assert.equal(result.rateLimitRetries, 1);
    assert.equal(clock.slept(), 10 * MINUTE, 'it never sleeps past the stop time');
    assert.equal((await fake.calls()).length, 2);
  });

  test('kill and resume between retry 2 and retry 3: retry 3 runs once, retries 1 and 2 are not repeated', async () => {
    const { fake, input } = await setup([...CUT_OFF.slice(0, 3), { write: { 'src.txt': 'ok\n' }, result: okResult('s-9') }]);
    const clock = stubClock(0, 6 * 60 * MINUTE);
    const killed = await runFixer({ ...input, backoff: { ...clock.backoff, waitsMs: RETRY_WAITS_MS.slice(0, 2) } });
    assert.equal(killed.status, 'deferred');
    assert.equal((await fake.calls()).length, 3);
    const resumed = await runFixer({ ...input, backoff: clock.backoff });
    assert.equal(resumed.status, 'patched', JSON.stringify(resumed));
    assert.equal((await fake.calls()).length, 4, 'one new call: retry 3');
    const again = await runFixer({ ...input, backoff: clock.backoff });
    assert.equal(again.status, 'patched');
    assert.equal((await fake.calls()).length, 4, 'a third run repeats nothing');
  });

  test('quota exhaustion in a retry still goes to the quota path', async () => {
    const { input } = await setup([CUT_OFF[0] as FakeStep, { stderr: QUOTA_LINE, result: failResult('s-3'), exit: 1 }]);
    const clock = stubClock(0, 6 * 60 * MINUTE);
    const result = await runFixer({ ...input, backoff: clock.backoff });
    assert.equal(result.status, 'quota-exhausted');
  });

  test('a 429 on stderr with a non-zero exit counts as a rate limit', async () => {
    const { fake, input } = await setup([{ stderr: 'HTTP 429 Claude Code stopped before it answered', stdout: 'nonsense', exit: 1 }, { write: { 'src.txt': 'ok\n' }, result: okResult('s-8') }]);
    const clock = stubClock(0, 6 * 60 * MINUTE);
    const result = await runFixer({ ...input, backoff: clock.backoff });
    assert.equal(result.status, 'patched', JSON.stringify(result));
    assert.equal(clock.slept(), 10 * MINUTE);
    assert.equal((await fake.calls()).length, 2);
  });
});

describe('ensureWorktree', () => {
  test('reuses its worktree and an existing branch; refuses a branch that does not descend from the patient commit', async () => {
    const { repos, scratch } = await setup([{ result: okResult('s') }]);
    const dir = join(scratch, 'one');
    assert.deepEqual(await ensureWorktree(repos.patient, dir, 'c-1', repos.sha), { ok: true, branch: 'winshift/c-1', created: true });
    assert.deepEqual(await ensureWorktree(repos.patient, dir, 'c-1', repos.sha), { ok: true, branch: 'winshift/c-1', created: false });
    await git(['worktree', 'remove', '--force', dir], { cwd: repos.patient });
    const again = await ensureWorktree(repos.patient, dir, 'c-1', repos.sha);
    assert.ok(again.ok && !again.created, 'the branch survives its worktree');
    await git(['worktree', 'remove', '--force', dir], { cwd: repos.patient });
    await git(['branch', 'winshift/c-2', repos.sha], { cwd: repos.patient });
    const newer = await commitFile(repos.patient, 'later.txt', 'x\n');
    const other = await ensureWorktree(repos.patient, join(scratch, 'two'), 'c-2', newer);
    assert.ok(!other.ok && /does not descend/.test(other.detail));
    assert.ok(await stat(join(scratch, 'two')).then(() => false, () => true), 'nothing was created');
  });

  test('a directory that is in the way is refused', async () => {
    const { repos, scratch } = await setup([{ result: okResult('s') }]);
    const result = await ensureWorktree(repos.patient, scratch, 'c-3', repos.sha);
    assert.ok(!result.ok && /not a worktree/.test(result.detail));
  });
});
