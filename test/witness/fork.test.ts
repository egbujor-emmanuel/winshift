import assert from 'node:assert/strict';
import { after, describe, test } from 'node:test';
import { enableActions, ensureFork, findOrCreateFork } from '../../src/witness/fork.ts';
import { createGithubClient } from '../../src/witness/github.ts';
import { sendJson, startFakeGithub, startServer } from './server.ts';
import type { FakeGithub, FakeGithubOptions, TestServer } from './server.ts';

const closers: TestServer[] = [];
after(async () => {
  for (const server of closers) await server.close();
});

async function setup(options: FakeGithubOptions = {}): Promise<{ fake: FakeGithub; client: ReturnType<typeof createGithubClient>; calls: () => string[] }> {
  const fake = await startFakeGithub(options);
  closers.push(fake.server);
  const client = createGithubClient({ token: 'tok', baseUrl: fake.server.url });
  return { fake, client, calls: () => fake.server.seen.map((seen) => `${seen.method} ${seen.url}`) };
}

const FAST = { sleep: async () => undefined, pollMs: 1 };

describe('ensureFork', () => {
  test('an existing fork is reused and Actions is switched on', async () => {
    const { client, calls, fake } = await setup({ forkExists: true });
    const result = await ensureFork(client, 'upstream-owner/widgets', FAST);
    assert.deepEqual(result, { ok: true, fork: { fullName: 'bot/widgets', defaultBranch: 'main', created: false } });
    assert.ok(!calls().some((call) => call.startsWith('POST')));
    assert.ok(calls().includes('PUT /repos/bot/widgets/actions/permissions'));
    assert.equal(fake.state.actionsEnabled, true);
    const put = fake.server.seen.find((seen) => seen.method === 'PUT');
    assert.deepEqual(JSON.parse(put?.body ?? ''), { enabled: true, allowed_actions: 'all' });
  });

  test('a missing fork is created and awaited until it answers', async () => {
    const { client, calls } = await setup({ forkExists: false, forkLagPolls: 2 });
    const result = await ensureFork(client, 'upstream-owner/widgets', FAST);
    assert.deepEqual(result, { ok: true, fork: { fullName: 'bot/widgets', defaultBranch: 'main', created: true } });
    assert.equal(calls().filter((call) => call.startsWith('POST')).length, 1);
    assert.equal(calls().filter((call) => call === 'GET /repos/bot/widgets').length, 4);
  });

  test('a second call changes nothing: no POST, no PUT', async () => {
    const { client, calls } = await setup();
    await ensureFork(client, 'upstream-owner/widgets', FAST);
    const before = calls().length;
    const again = await ensureFork(client, 'upstream-owner/widgets', FAST);
    assert.equal(again.ok && again.fork.created, false);
    const added = calls().slice(before);
    assert.ok(added.every((call) => call.startsWith('GET')), added.join(', '));
  });

  test('Actions already enabled is left alone', async () => {
    const { client, calls } = await setup({ forkExists: true, actionsEnabled: true });
    assert.deepEqual(await enableActions(client, 'bot/widgets'), { ok: true, changed: false });
    assert.ok(!calls().some((call) => call.startsWith('PUT')));
  });

  test('a fork that never appears is a typed failure at the deadline', async () => {
    const { client } = await setup({ forkExists: false, forkLagPolls: 1000 });
    let clock = 0;
    const result = await findOrCreateFork(client, 'upstream-owner/widgets', { sleep: async (ms) => void (clock += ms), now: () => clock, deadlineMs: 5000, pollMs: 1000 });
    assert.deepEqual(result, { ok: false, step: 'fork', detail: 'the new fork did not answer before the deadline' });
  });

  test('a repository of ours that is not a fork of the upstream is refused', async () => {
    const server = await startServer((request, response) => {
      if (request.url === '/user') return sendJson(response, 200, { login: 'bot' });
      sendJson(response, 200, { full_name: 'bot/widgets', fork: false, default_branch: 'main' });
    });
    closers.push(server);
    const client = createGithubClient({ token: 'tok', baseUrl: server.url });
    const result = await findOrCreateFork(client, 'upstream-owner/widgets', FAST);
    assert.equal(result.ok, false);
    assert.match(result.ok ? '' : result.detail, /not a fork of upstream-owner\/widgets/);
  });

  test('API errors name the step that failed', async () => {
    const down = await startServer((_request, response) => sendJson(response, 500, { message: 'boom' }));
    closers.push(down);
    const client = createGithubClient({ token: 'tok', baseUrl: down.url });
    assert.deepEqual(await ensureFork(client, 'upstream-owner/widgets', FAST), { ok: false, step: 'user', detail: 'http: HTTP 500: boom' });
    const noLogin = await startServer((_request, response) => sendJson(response, 200, { login: '' }));
    closers.push(noLogin);
    const second = createGithubClient({ token: 'tok', baseUrl: noLogin.url });
    assert.equal((await ensureFork(second, 'upstream-owner/widgets', FAST)).ok, false);
    const noActions = await startServer((request, response) => {
      if (request.url === '/user') return sendJson(response, 200, { login: 'bot' });
      sendJson(response, request.url.includes('permissions') ? 403 : 200, { full_name: 'bot/widgets', fork: true, parent: { full_name: 'Upstream-Owner/Widgets' }, message: 'no admin' });
    });
    closers.push(noActions);
    const third = createGithubClient({ token: 'tok', baseUrl: noActions.url });
    const result = await ensureFork(third, 'upstream-owner/widgets', FAST);
    assert.equal(result.ok === false && result.step, 'actions');
  });

  test('an invalid repository name throws before any request', async () => {
    const { client, fake } = await setup();
    await assert.rejects(ensureFork(client, 'not a repo', FAST), /invalid repository name/);
    await assert.rejects(ensureFork(client, 'a/b/c', FAST), /invalid repository name/);
    await assert.rejects(ensureFork(client, '../x', FAST), /invalid repository name/);
    assert.equal(fake.server.seen.length, 0);
  });
});
