import assert from 'node:assert/strict';
import { after, describe, test } from 'node:test';
import { pushWitnessBranch, witnessBranchName } from '../../src/witness/branch.ts';
import { git, tokenEnvironment } from '../../src/witness/git.ts';
import { WITNESS_WORKFLOW_PATH } from '../../src/witness/workflow.ts';
import { makeRepos } from './repo.ts';
import type { TestRepos } from './repo.ts';

const cleanups: TestRepos[] = [];
after(async () => {
  for (const repos of cleanups) await repos.cleanup();
});

async function setup(): Promise<TestRepos> {
  const repos = await makeRepos();
  cleanups.push(repos);
  return repos;
}

const WORKFLOW = 'name: test\n';
const FORK = { fullName: 'bot/widgets' };

describe('pushWitnessBranch', () => {
  test('pushes one commit on the patient commit that only writes the workflow, and leaves the clone alone', async () => {
    const { patient, remote, sha } = await setup();
    const headBefore = await git(['rev-parse', 'HEAD'], { cwd: patient });
    const result = await pushWitnessBranch(FORK, sha, { repoDir: patient, workflow: WORKFLOW, pushUrl: remote });
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.branch, `winshift/witness/${sha.slice(0, 7)}`);
    assert.equal(result.pushed, true);
    const onRemote = await git(['rev-parse', `refs/heads/${result.branch}`], { cwd: remote });
    assert.equal(onRemote, result.headSha);
    assert.equal(await git(['rev-parse', `${result.headSha}^`], { cwd: remote }), sha);
    assert.equal(await git(['diff', '--name-status', sha, result.headSha], { cwd: remote }), `A\t${WITNESS_WORKFLOW_PATH}`);
    assert.equal(await git(['show', `${result.headSha}:${WITNESS_WORKFLOW_PATH}`], { cwd: remote }), WORKFLOW.trim());
    assert.equal(await git(['rev-parse', 'HEAD'], { cwd: patient }), headBefore);
    assert.equal(await git(['status', '--porcelain'], { cwd: patient }), '');
  });

  test('a second call finds the branch on the fork and pushes nothing', async () => {
    const { patient, remote, sha } = await setup();
    const first = await pushWitnessBranch(FORK, sha, { repoDir: patient, workflow: WORKFLOW, pushUrl: remote });
    const second = await pushWitnessBranch(FORK, sha, { repoDir: patient, workflow: WORKFLOW, pushUrl: remote });
    assert.deepEqual(second, { ok: true, branch: first.ok ? first.branch : '', headSha: first.ok ? first.headSha : '', pushed: false });
  });

  test('the same inputs give the same commit, whichever fork it goes to', async () => {
    const one = await setup();
    const two = await setup();
    const a = await pushWitnessBranch(FORK, one.sha, { repoDir: one.patient, workflow: WORKFLOW, pushUrl: one.remote });
    const b = await pushWitnessBranch(FORK, one.sha, { repoDir: one.patient, workflow: WORKFLOW, pushUrl: two.remote });
    assert.equal(a.ok && b.ok && a.headSha === b.headSha, true);
    assert.equal(b.ok && b.pushed, true);
  });

  test('an equivalent commit someone else pushed is kept, not replaced', async () => {
    const { patient, remote, sha } = await setup();
    const first = await pushWitnessBranch(FORK, sha, { repoDir: patient, workflow: WORKFLOW, pushUrl: remote });
    assert.ok(first.ok);
    const tree = await git(['rev-parse', `${first.ok ? first.headSha : ''}^{tree}`], { cwd: patient });
    const env = { GIT_AUTHOR_NAME: 'x', GIT_AUTHOR_EMAIL: 'x@example.test', GIT_COMMITTER_NAME: 'x', GIT_COMMITTER_EMAIL: 'x@example.test' };
    const other = await git(['-c', 'commit.gpgsign=false', 'commit-tree', tree, '-p', sha, '-m', 'someone else'], { cwd: patient, env });
    await git(['push', '--force', remote, `${other}:refs/heads/${first.ok ? first.branch : ''}`], { cwd: patient });
    const again = await pushWitnessBranch(FORK, sha, { repoDir: patient, workflow: WORKFLOW, pushUrl: remote });
    assert.deepEqual(again.ok && [again.headSha, again.pushed], [other, false]);
  });

  test('a different workflow replaces the branch on the fork', async () => {
    const { patient, remote, sha } = await setup();
    const first = await pushWitnessBranch(FORK, sha, { repoDir: patient, workflow: WORKFLOW, pushUrl: remote });
    const next = await pushWitnessBranch(FORK, sha, { repoDir: patient, workflow: 'name: changed\n', pushUrl: remote });
    assert.ok(first.ok && next.ok);
    if (!first.ok || !next.ok) return;
    assert.equal(next.pushed, true);
    assert.notEqual(next.headSha, first.headSha);
    assert.equal(await git(['rev-parse', `refs/heads/${next.branch}`], { cwd: remote }), next.headSha);
  });

  test('a commit the clone does not have, or a push that fails, is a typed failure', async () => {
    const { patient, remote, sha } = await setup();
    const missing = await pushWitnessBranch(FORK, 'f'.repeat(40), { repoDir: patient, workflow: WORKFLOW, pushUrl: remote });
    assert.equal(missing.ok, false);
    const broken = await pushWitnessBranch(FORK, sha, { repoDir: patient, workflow: WORKFLOW, pushUrl: `${remote}-missing` });
    assert.equal(broken.ok, false);
    const nowhere = await pushWitnessBranch(FORK, sha, { repoDir: `${patient}-missing`, workflow: WORKFLOW, pushUrl: remote });
    assert.equal(nowhere.ok, false);
  });

  test('a commit that is not a full SHA is refused', () => {
    for (const sha of ['abc1234', 'F'.repeat(40), '', 'main']) assert.throws(() => witnessBranchName(sha), /full 40-character/);
    assert.equal(witnessBranchName('0123456789abcdef0123456789abcdef01234567'), 'winshift/witness/0123456');
  });
});

describe('tokenEnvironment', () => {
  test('sends the token as a header for github.com only, through the environment', () => {
    const env = tokenEnvironment('tok', 'https://github.com/bot/widgets.git');
    assert.equal(env.GIT_CONFIG_KEY_0, 'http.https://github.com/.extraheader');
    assert.equal(env.GIT_CONFIG_VALUE_0, `Authorization: basic ${Buffer.from('x-access-token:tok').toString('base64')}`);
    assert.deepEqual(tokenEnvironment('tok', 'https://evil.example/bot/widgets.git'), {});
    assert.deepEqual(tokenEnvironment('tok', 'C:\\repos\\fork.git'), {});
    assert.deepEqual(tokenEnvironment(undefined, 'https://github.com/a/b.git'), {});
  });
});
