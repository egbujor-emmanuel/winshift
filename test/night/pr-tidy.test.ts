/**
 * The tidy step: a draft PR whose fix branch carries files a test run left behind loses them in one `chore:` commit,
 * pushed to our fork after `assertOwnFork` and announced in one comment. Real temp git repos, the fake GitHub, no network.
 */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, describe, test } from 'node:test';
import { IDENTITY, ensureWorktree } from '../../src/fix/worktree.ts';
import type { EventData } from '../../src/log/events.ts';
import { excludeByproducts } from '../../src/night/byproducts.ts';
import { nightPaths } from '../../src/night/paths.ts';
import type { PatientCtx } from '../../src/night/patient-steps.ts';
import { TIDY_MESSAGE, tidyMarker, tidyPrs } from '../../src/night/pr-tidy.ts';
import type { TidyDeps } from '../../src/night/pr-tidy.ts';
import { createStore } from '../../src/night/store.ts';
import type { pushStep } from '../../src/report/reporter.ts';
import { git } from '../../src/witness/git.ts';
import { makeRepos } from '../witness/repo.ts';
import { startFakeGithub } from '../witness/server.ts';
import type { FakeGithub } from '../witness/server.ts';

const BYPRODUCT = '_fixture_dot/.hidden';
const cleanups: (() => Promise<void> | void)[] = [];

after(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup();
});

type PushInput = Parameters<typeof pushStep>[0];

interface Case {
  ctx: PatientCtx;
  fake: FakeGithub;
  events: Array<{ kind: string; data: EventData }>;
  pushes: PushInput[];
  push: NonNullable<TidyDeps['push']>;
  branchHead(): Promise<string>;
  base: string;
  remote: string;
}

async function put(dir: string, name: string, text = 'x\n'): Promise<void> {
  await mkdir(dirname(join(dir, name)), { recursive: true });
  await writeFile(join(dir, name), text);
}

/** A clone that excludes `_fixture_dot/.hidden`, a fix branch (with that file when `carries`) and the records of an accepted cluster `c-1`. */
async function makeCase(options: { carries: boolean; prUrl?: string }): Promise<Case> {
  const repos = await makeRepos();
  cleanups.push(repos.cleanup);
  const fake = await startFakeGithub();
  cleanups.push(() => fake.server.close());
  const work = await mkdtemp(join(tmpdir(), 'winshift-tidy-'));
  cleanups.push(() => rm(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const paths = nightPaths(work, '2026-12-22');
  const events: Case['events'] = [];
  const log = { event: (kind: string, data: EventData = {}) => { events.push({ kind, data }); return undefined as never; } };
  await put(repos.patient, BYPRODUCT);
  await excludeByproducts(repos.patient, log, 'upstream-owner/widgets');
  events.length = 0;

  const worktree = join(paths.worktreesDir, 'widgets', 'c-1');
  const made = await ensureWorktree(repos.patient, worktree, 'c-1', repos.sha);
  assert.equal(made.ok, true);
  await put(worktree, 'cli.js', 'fixed\n');
  if (options.carries) await put(worktree, BYPRODUCT);
  await git(['add', '-f', '-A'], { cwd: worktree });
  await git(['-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'fix: the real fix'], { cwd: worktree, env: IDENTITY });

  const store = createStore(join(paths.stateDir, 'patients', paths.date, 'widgets'));
  await store.write('prepare', { sha: repos.sha, packageManager: 'npm', lockfile: undefined, installed: false });
  await store.write('cluster-c-1', { status: 'accepted', detail: 'ok' });
  await store.write('pr-c-1', { url: options.prUrl ?? 'https://github.com/bot/widgets/pull/1', number: 1 });
  await store.write('watch-known', { sha: repos.sha, clusters: [{ id: 'c-1', keys: ['k'], scope: '' }] });
  const config = {
    paths,
    log,
    env: { GITHUB_TOKEN: 'tok' },
    phase: () => undefined,
    github: { baseUrl: fake.server.url, pushUrl: repos.remote, client: { sleep: async () => undefined } },
  };
  const ctx = { config, patient: { upstream: 'upstream-owner/widgets' }, store, repoDir: repos.patient, evidenceDir: join(work, 'evidence') } as unknown as PatientCtx;
  const pushes: PushInput[] = [];
  const push: Case['push'] = async (input) => {
    pushes.push(input);
    return { pushed: true };
  };
  return { ctx, fake, events, pushes, push, base: repos.sha, remote: repos.remote, branchHead: () => git(['rev-parse', 'refs/heads/winshift/c-1'], { cwd: repos.patient }) };
}

describe('tidyPrs', () => {
  test('removes a byproduct from the fix branch once: one commit, one push after assertOwnFork, one comment, one event', async () => {
    const c = await makeCase({ carries: true });
    const before = await c.branchHead();

    assert.equal(await tidyPrs(c.ctx, 1, { push: c.push }), 1);
    const head = await c.branchHead();
    assert.notEqual(head, before);
    assert.equal(await git(['rev-list', '--count', `${c.base}..${head}`], { cwd: c.ctx.repoDir }), '2', 'the fix commit and one tidy commit');
    assert.equal(await git(['log', '-1', '--format=%s', head], { cwd: c.ctx.repoDir }), TIDY_MESSAGE);
    assert.equal(await git(['ls-tree', '-r', '--name-only', head], { cwd: c.ctx.repoDir }), 'cli.js\npackage.json');
    assert.equal(await git(['diff', '--name-only', `${before}..${head}`], { cwd: c.ctx.repoDir }), BYPRODUCT);
    assert.equal(c.pushes.length, 1);
    assert.equal(c.pushes[0]?.headSha, head);
    assert.equal(c.pushes[0]?.branch, 'winshift/c-1');
    assert.equal(c.fake.state.comments.length, 1);
    const [comment] = c.fake.state.comments;
    assert.equal(comment?.issue, 1);
    assert.ok(comment?.body.includes(tidyMarker('c-1', head)));
    assert.ok(comment?.body.includes(`\`${BYPRODUCT}\``));
    assert.ok(comment?.body.includes('otherwise unchanged'));
    assert.deepEqual(c.events.filter((event) => event.kind === 'pr.tidied'), [{ kind: 'pr.tidied', data: { repo: 'upstream-owner/widgets', clusterId: 'c-1', number: 1, removed: [BYPRODUCT] } }]);

    assert.equal(await tidyPrs(c.ctx, 1, { push: c.push }), 0, 'the same head again does nothing');
    assert.equal(await tidyPrs(c.ctx, 2, { push: c.push }), 0, 'and so does the next round');
    assert.equal(await c.branchHead(), head);
    assert.equal(c.pushes.length, 1);
    assert.equal(c.fake.state.comments.length, 1);
    assert.equal(c.events.filter((event) => event.kind === 'pr.tidied').length, 1);
  });

  test('pushes the tidy commit to the fork with the real push', async () => {
    const c = await makeCase({ carries: true });
    assert.equal(await tidyPrs(c.ctx, 1), 1);
    const remote = await git(['rev-parse', 'refs/heads/winshift/c-1'], { cwd: c.remote });
    assert.equal(remote, await c.branchHead());
    assert.equal(c.fake.state.comments.length, 1);
  });

  test('leaves a branch without byproducts alone', async () => {
    const c = await makeCase({ carries: false });
    const before = await c.branchHead();
    assert.equal(await tidyPrs(c.ctx, 1, { push: c.push }), 0);
    assert.equal(await c.branchHead(), before);
    assert.equal(c.pushes.length, 0);
    assert.equal(c.fake.state.comments.length, 0);
    assert.deepEqual(c.events, []);
  });

  test('does not push when assertOwnFork refuses the fork', async () => {
    const c = await makeCase({ carries: true, prUrl: 'https://github.com/someone-else/widgets/pull/1' });
    assert.equal(await tidyPrs(c.ctx, 1, { push: c.push }), 0);
    assert.equal(c.pushes.length, 0);
    assert.equal(c.fake.state.comments.length, 0);
    assert.equal(c.events.filter((event) => event.kind === 'pr.tidied').length, 0);
    const failed = c.events.find((event) => event.kind === 'step.failed');
    assert.equal(failed?.data.step, 'tidy');
    assert.match(String(failed?.data.error), /not the authenticated user bot/);
  });

  test('a failed push is retried next round without a second commit, then comments once', async () => {
    const c = await makeCase({ carries: true });
    const failing: NonNullable<TidyDeps['push']> = async () => {
      throw new Error('the fork is down');
    };
    assert.equal(await tidyPrs(c.ctx, 1, { push: failing }), 0);
    const head = await c.branchHead();
    assert.equal(c.fake.state.comments.length, 0);
    assert.match(String(c.events.find((event) => event.kind === 'step.failed')?.data.error), /the fork is down/);

    assert.equal(await tidyPrs(c.ctx, 2, { push: c.push }), 1);
    assert.equal(await c.branchHead(), head, 'no second tidy commit');
    assert.equal(c.pushes.length, 1);
    assert.equal(c.fake.state.comments.length, 1);
    assert.equal(c.events.filter((event) => event.kind === 'pr.tidied').length, 1);
  });

  test('does nothing for a patient that was never followed', async () => {
    const c = await makeCase({ carries: true });
    await c.ctx.store.write('watch-known', { sha: c.base, clusters: [] });
    assert.equal(await tidyPrs(c.ctx, 1, { push: c.push }), 0);
    assert.equal(c.pushes.length, 0);
  });
});
