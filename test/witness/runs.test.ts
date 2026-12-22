import assert from 'node:assert/strict';
import { after, describe, test } from 'node:test';
import { createGithubClient } from '../../src/witness/github.ts';
import type { ApiError, ApiResult, GithubClient } from '../../src/witness/github.ts';
import { WITNESS_ARTIFACT_NAME } from '../../src/witness/workflow.ts';
import { awaitWitnessRun } from '../../src/witness/runs.ts';
import { buildZip } from './zip-builder.ts';
import { startFakeGithub, startServer } from './server.ts';
import type { FakeGithubOptions, TestServer } from './server.ts';

const SHA = 'a'.repeat(40);
const BRANCH = 'winshift/witness/aaaaaaa';
const TOKEN = 'tok-secret';
const closers: TestServer[] = [];
after(async () => {
  for (const server of closers) await server.close();
});

const RESULT = { status: 'completed', runner: 'vitest', totals: { total: 3, passed: 2, failed: 1, skipped: 0 }, failures: [{ file: 'a.test.js', title: 't', message: 'm' }] };

async function setup(options: FakeGithubOptions) {
  const fake = await startFakeGithub({ headSha: SHA, ...options });
  closers.push(fake.server);
  return { fake, client: createGithubClient({ token: TOKEN, baseUrl: fake.server.url }) };
}

function clock(): { now: () => number; sleep: (ms: number) => Promise<void>; slept: number[] } {
  let time = 0;
  const slept: number[] = [];
  return { now: () => time, sleep: async (ms) => void (slept.push(ms), (time += ms)), slept };
}

describe('awaitWitnessRun network retries', () => {
  const ZIP = buildZip([{ name: 'witness.json', data: Buffer.from(JSON.stringify(RESULT)) }]);
  const offline: ApiError = { ok: false, kind: 'network', detail: 'fetch failed' };

  function stub(downloads: ApiResult<Buffer>[]) {
    const calls = { download: 0 };
    const client = {
      baseUrl: 'http://stub',
      async json(_method: string, path: string): Promise<ApiResult<unknown>> {
        const value = path.includes('/artifacts') ? { artifacts: [{ id: 5, name: WITNESS_ARTIFACT_NAME }] } : { workflow_runs: [{ id: 9, status: 'completed', conclusion: 'success', head_sha: SHA }] };
        return { ok: true, status: 200, value };
      },
      async download(): Promise<ApiResult<Buffer>> {
        return downloads[Math.min(calls.download++, downloads.length - 1)] as ApiResult<Buffer>;
      },
    } as unknown as GithubClient;
    return { client, calls };
  }

  test('a download that fails on the network twice then succeeds is completed, after 30 and 60 s', async () => {
    const { client, calls } = stub([offline, offline, { ok: true, status: 200, value: ZIP }]);
    const timing = clock();
    const result = await awaitWitnessRun(client, 'bot/widgets', BRANCH, SHA, { now: timing.now, sleep: timing.sleep });
    assert.equal(result.status, 'completed');
    assert.deepEqual(timing.slept, [30_000, 60_000]);
    assert.equal(calls.download, 3);
  });

  test('a download that always fails on the network is an error after four tries, with the last detail', async () => {
    const { client, calls } = stub([offline, offline, offline, { ...offline, detail: 'last failure' }]);
    const timing = clock();
    const result = await awaitWitnessRun(client, 'bot/widgets', BRANCH, SHA, { now: timing.now, sleep: timing.sleep });
    assert.equal(result.status, 'error');
    assert.match(result.status === 'error' ? result.detail : '', /downloading the artifact: network: last failure/);
    assert.equal(calls.download, 4);
    assert.deepEqual(timing.slept, [30_000, 60_000, 120_000]);
  });

  test('listing runs and listing artifacts are retried too', async () => {
    let listings = 0;
    const { client } = stub([{ ok: true, status: 200, value: ZIP }]);
    const inner = client.json.bind(client);
    const flaky = { ...client, download: client.download.bind(client), json: async (method: string, path: string) => (listings++ < 2 ? offline : inner(method, path)) } as GithubClient;
    const timing = clock();
    const result = await awaitWitnessRun(flaky, 'bot/widgets', BRANCH, SHA, { now: timing.now, sleep: timing.sleep });
    assert.equal(result.status, 'completed');
    assert.deepEqual(timing.slept, [30_000, 60_000]);
  });

  test('another failure kind is an error at once, with no sleep', async () => {
    const { client, calls } = stub([{ ok: false, kind: 'forbidden', detail: 'no' }]);
    const timing = clock();
    const result = await awaitWitnessRun(client, 'bot/widgets', BRANCH, SHA, { now: timing.now, sleep: timing.sleep });
    assert.equal(result.status, 'error');
    assert.equal(calls.download, 1);
    assert.deepEqual(timing.slept, []);
  });

  test('a retry wait that would pass the deadline is an error without sleeping', async () => {
    const { client, calls } = stub([offline]);
    const timing = clock();
    const result = await awaitWitnessRun(client, 'bot/widgets', BRANCH, SHA, { now: timing.now, sleep: timing.sleep, deadlineMs: 20_000 });
    assert.equal(result.status, 'error');
    assert.equal(calls.download, 1);
    assert.deepEqual(timing.slept, []);
  });
});

describe('awaitWitnessRun', () => {
  test('polls with backoff until the run completes, then reads witness.json from the artifact', async () => {
    const zip = buildZip([{ name: 'witness.json', data: Buffer.from(JSON.stringify(RESULT)) }]);
    const other = await startServer((_request, response) => void response.writeHead(200).end(zip));
    closers.push(other);
    const { client, fake } = await setup({ runStatuses: ['none', 'queued', 'in_progress', 'completed'], artifactZip: zip, redirectUrl: `${other.url}/blob` });
    const timing = clock();
    const result = await awaitWitnessRun(client, 'bot/widgets', BRANCH, SHA, { now: timing.now, sleep: timing.sleep });
    assert.equal(result.status, 'completed');
    if (result.status !== 'completed') return;
    assert.equal(result.runId, 77);
    assert.equal(result.conclusion, 'success');
    assert.deepEqual(result.file, RESULT);
    assert.deepEqual(timing.slept, [5000, 7500, 11_250]);
    assert.equal(fake.state.runPolls, 4);
    const query = new URL(fake.server.seen[0].url, 'http://x').searchParams;
    assert.deepEqual([query.get('branch'), query.get('head_sha')], [BRANCH, SHA]);
    assert.equal(other.seen.length, 1);
    assert.equal(other.seen[0].headers.authorization, undefined, 'the token never reaches the redirect host');
    assert.ok(!JSON.stringify(other.seen).includes(TOKEN));
  });

  test('the interval stops growing at its maximum', async () => {
    const { client } = await setup({ runStatuses: ['queued', 'queued', 'queued', 'queued', 'completed'] });
    const timing = clock();
    await awaitWitnessRun(client, 'bot/widgets', BRANCH, SHA, { now: timing.now, sleep: timing.sleep, initialIntervalMs: 10, maxIntervalMs: 20 });
    assert.deepEqual(timing.slept, [10, 15, 20, 20]);
  });

  test('a run that never completes is a timeout, with what was seen', async () => {
    const { client } = await setup({ runStatuses: ['in_progress'] });
    const timing = clock();
    const result = await awaitWitnessRun(client, 'bot/widgets', BRANCH, SHA, { now: timing.now, sleep: timing.sleep, deadlineMs: 20_000 });
    assert.equal(result.status, 'timeout');
    assert.match(result.status === 'timeout' ? result.detail : '', /run 77 is in_progress/);
    const none = await setup({ runStatuses: ['none'] });
    const empty = await awaitWitnessRun(none.client, 'bot/widgets', BRANCH, SHA, { ...clock(), deadlineMs: 1000 });
    assert.match(empty.status === 'timeout' ? empty.detail : '', /no run appeared/);
  });

  test('a completed run without an artifact is no-artifact, not an error', async () => {
    const { client } = await setup({ runStatuses: ['completed'] });
    const result = await awaitWitnessRun(client, 'bot/widgets', BRANCH, SHA, clock());
    assert.equal(result.status, 'no-artifact');
    assert.match(result.status === 'no-artifact' ? result.detail : '', /without a winshift-witness artifact/);
  });

  test('a bad zip, a missing entry and a bad file are no-artifact with the reason', async () => {
    const cases: [Buffer, RegExp][] = [
      [Buffer.from('not a zip at all, just text bytes'), /artifact is unusable/],
      [buildZip([{ name: 'other.json', data: Buffer.from('{}') }]), /not found/],
      [buildZip([{ name: 'witness.json', data: Buffer.from('{"status":"mystery"}') }]), /no known status/],
      [buildZip([{ name: 'witness.json', data: Buffer.from('nope') }]), /not valid JSON/],
    ];
    for (const [zip, pattern] of cases) {
      const { client } = await setup({ artifactZip: zip });
      const result = await awaitWitnessRun(client, 'bot/widgets', BRANCH, SHA, clock());
      assert.equal(result.status, 'no-artifact');
      assert.match(result.status === 'no-artifact' ? result.detail : '', pattern);
    }
  });

  test('API failures are an error result', async () => {
    const server = await startServer((_request, response) => void response.writeHead(500).end('{}'));
    closers.push(server);
    const client = createGithubClient({ token: TOKEN, baseUrl: server.url });
    const result = await awaitWitnessRun(client, 'bot/widgets', BRANCH, SHA, clock());
    assert.equal(result.status, 'error');
    assert.match(result.status === 'error' ? result.detail : '', /listing workflow runs: http/);
  });

  test('a run of another commit or another workflow is ignored', async () => {
    const { client } = await setup({ runStatuses: ['completed'], headSha: 'b'.repeat(40) });
    const result = await awaitWitnessRun(client, 'bot/widgets', BRANCH, SHA, { ...clock(), deadlineMs: 1000 });
    assert.equal(result.status, 'timeout');
  });
});
