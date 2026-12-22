import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { buildPrBody, inline, prTitle } from '../../src/report/pr-body.ts';
import { assertOwnFork, openDraftPr } from '../../src/report/reporter.ts';
import type { ReporterInput } from '../../src/report/reporter.ts';
import { createGithubClient } from '../../src/witness/github.ts';
import { git } from '../../src/witness/git.ts';
import { makeRepos } from '../witness/repo.ts';
import { startFakeGithub } from '../witness/server.ts';

const CLUSTER = 'c-0123456789ab';
const BRANCH = `winshift/${CLUSTER}`;
const cleanups: Array<() => Promise<void> | void> = [];

after(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup();
});

async function setup() {
  const repos = await makeRepos();
  cleanups.push(() => repos.cleanup());
  const journalDir = await mkdtemp(join(tmpdir(), 'winshift-reporter-'));
  cleanups.push(() => rm(journalDir, { recursive: true, force: true }));
  await git(['branch', BRANCH, repos.sha], { cwd: repos.patient });
  const fake = await startFakeGithub({ forkExists: true });
  cleanups.push(() => fake.server.close());
  const input: ReporterInput = {
    client: createGithubClient({ token: 'tok', baseUrl: fake.server.url }),
    upstream: 'upstream-owner/widgets',
    repoDir: repos.patient,
    journalDir,
    clusterId: CLUSTER,
    branch: BRANCH,
    headSha: repos.sha,
    compose: async (fork) => ({ title: 'fix: it', body: `on ${fork.fullName}` }),
    token: 'tok',
    pushUrl: repos.remote,
  };
  return { repos, fake, input };
}

test('opens one draft pull request on the fork, pushes the branch, and a second run does nothing new', async () => {
  const { repos, fake, input } = await setup();
  const first = await openDraftPr(input);
  assert.ok(first.ok, JSON.stringify(first));
  assert.equal(first.fork, 'bot/widgets');
  assert.equal(first.created, true);
  assert.equal(fake.state.pulls.length, 1);
  const [pull] = fake.state.pulls;
  assert.equal(pull?.draft, true);
  assert.deepEqual(pull?.base, { ref: 'main' });
  assert.deepEqual(pull?.head, { ref: BRANCH });
  assert.equal(await git(['rev-parse', `refs/heads/${BRANCH}`], { cwd: repos.remote }), repos.sha);

  const replayed = await openDraftPr(input);
  assert.ok(replayed.ok && replayed.url === first.url);
  const nextNight = await openDraftPr({ ...input, epochId: 'night-2' });
  assert.ok(nextNight.ok, JSON.stringify(nextNight));
  assert.equal(nextNight.created, false, 'the open pull request is found, not opened again');
  assert.equal(fake.server.seen.filter((seen) => seen.method === 'POST' && seen.url.includes('/pulls')).length, 1);
  assert.equal(fake.server.seen.every((seen) => !/merge/.test(seen.url)), true, 'nothing is ever merged');
  assert.equal(fake.server.seen.some((seen) => seen.url.includes('/repos/upstream-owner/')), false, 'the upstream repository is never called');
});

test('a branch that moved off the accepted head is not pushed', async () => {
  const { fake, input } = await setup();
  const result = await openDraftPr({ ...input, headSha: 'b'.repeat(40) });
  assert.equal(result.ok, false);
  assert.equal(!result.ok && result.step, 'push');
  assert.equal(fake.state.pulls.length, 0);
});

test('a wrong branch name or head is refused before any call', async () => {
  const { fake, input } = await setup();
  const wrongBranch = await openDraftPr({ ...input, branch: 'main' });
  assert.equal(!wrongBranch.ok && wrongBranch.step, 'input');
  const wrongHead = await openDraftPr({ ...input, headSha: 'abc' });
  assert.equal(!wrongHead.ok && wrongHead.step, 'input');
  assert.equal(fake.server.seen.length, 0);
});

test('assertOwnFork refuses the upstream repository and a fork of another owner', () => {
  assert.doesNotThrow(() => assertOwnFork('bot', 'bot/widgets', 'upstream-owner/widgets'));
  assert.doesNotThrow(() => assertOwnFork('Bot', 'bot/widgets', 'upstream-owner/widgets'));
  assert.throws(() => assertOwnFork('bot', 'upstream-owner/widgets', 'upstream-owner/widgets'), /upstream repository/);
  assert.throws(() => assertOwnFork('upstream-owner', 'Upstream-Owner/Widgets', 'upstream-owner/widgets'), /upstream repository/);
  assert.throws(() => assertOwnFork('bot', 'someone/widgets', 'upstream-owner/widgets'), /not the authenticated user bot/);
});

test('the pull request title and body carry no profile directory', () => {
  const home = homedir();
  const body = buildPrBody({ upstream: 'o/r', clusterId: 'c-1', cls: 'X', evidence: join(home, 'a'), tests: [`${join(home, 't.js')} :: x`], windowsBefore: `in ${home}`, windowsAfter: '', checks: [] });
  assert.ok(!body.includes(home));
  assert.ok(body.includes('<HOME>'));
  assert.ok(!prTitle({ cls: 'X', upstream: home, clusterId: 'c-1' }).includes(home));
});

test('the pull request body names the class, tests, Windows before and after, Linux run, checks and session', () => {
  const body = buildPrBody({ upstream: 'o/r', clusterId: CLUSTER, cls: 'PATH_SEPARATOR', evidence: 'expected `a/b`\nline two', tests: Array.from({ length: 32 }, (_, i) => `t.js :: case ${i}`), windowsBefore: '32 failing', windowsAfter: 'all pass', linuxRunUrl: 'https://github.com/bot/r/actions/runs/7', checks: [{ name: 'anti-cheat', status: 'passed', detail: 'no test weakened' }], sessionId: 'sess-9' });
  for (const part of ['PATH_SEPARATOR', 't.js :: case 0', '...and 2 more', '32 failing', 'all pass', '/actions/runs/7', 'anti-cheat: **passed**', 'sess-9', 'draft']) assert.ok(body.includes(part), part);
  assert.ok(!body.includes('expected `a/b`'), 'backticks from the patient are neutralised');
  assert.equal(inline('a\n b `c`', 5), 'a ...');
  assert.match(prTitle({ cls: 'X', upstream: 'o/r', clusterId: 'c-1' }), /X failures in o\/r/);
  assert.match(buildPrBody({ upstream: 'o/r', clusterId: 'c-1', cls: 'X', evidence: '', tests: [], windowsBefore: '', windowsAfter: '', checks: [] }), /not available[\s\S]*unknown/);
});

test('the checks list of the pull request body has the sonar line with the dashboard link', () => {
  const url = 'https://sonarcloud.io/dashboard?id=o_r&branch=winshift%2Fc-1';
  const body = buildPrBody({ upstream: 'o/r', clusterId: 'c-1', cls: 'X', evidence: '', tests: [], windowsBefore: '', windowsAfter: '', checks: [{ name: 'linux-witness', status: 'passed', detail: 'ok' }, { name: 'sonar', status: 'passed', detail: 'quality gate OK on winshift/c-1, 0 new issues', url }] });
  assert.ok(body.includes(`- sonar: **passed** - quality gate OK on winshift/c-1, 0 new issues - ${url}`));
  assert.ok(body.includes('- linux-witness: **passed** - ok\n'), 'a check with no link has none');
});
