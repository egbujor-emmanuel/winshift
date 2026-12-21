import assert from 'node:assert/strict';
import { after, describe, test } from 'node:test';
import { createGithubClient, rateLimitWaitMs, tokenFromEnv } from '../../src/witness/github.ts';
import type { GithubClient } from '../../src/witness/github.ts';
import { sendJson, startServer } from './server.ts';
import type { TestServer } from './server.ts';

const TOKEN = 'ghp_secrettoken123';
const servers: TestServer[] = [];
after(async () => {
  for (const server of servers) await server.close();
});

async function clientFor(handler: Parameters<typeof startServer>[0], extra: Partial<Parameters<typeof createGithubClient>[0]> = {}): Promise<{ client: GithubClient; server: TestServer }> {
  const server = await startServer(handler);
  servers.push(server);
  return { client: createGithubClient({ token: TOKEN, baseUrl: server.url, sleep: async () => undefined, ...extra }), server };
}

describe('GitHub client requests', () => {
  test('sends the API headers and the token, and parses the JSON', async () => {
    const { client, server } = await clientFor((_request, response) => sendJson(response, 200, { login: 'bot' }));
    const result = await client.json('POST', '/user', { a: 1 });
    assert.deepEqual(result, { ok: true, status: 200, value: { login: 'bot' } });
    const [seen] = server.seen;
    assert.equal(seen.headers.accept, 'application/vnd.github+json');
    assert.equal(seen.headers['x-github-api-version'], '2022-11-28');
    assert.equal(seen.headers.authorization, `Bearer ${TOKEN}`);
    assert.equal(seen.headers['content-type'], 'application/json');
    assert.equal(seen.body, '{"a":1}');
  });

  test('an empty body is an undefined value; a non-JSON body is invalid-response', async () => {
    const empty = await clientFor((_request, response) => void response.writeHead(204).end());
    assert.deepEqual(await empty.client.json('PUT', '/x'), { ok: true, status: 204, value: undefined });
    const bad = await clientFor((_request, response) => void response.writeHead(200).end('<html>'));
    const result = await bad.client.json('GET', '/x');
    assert.equal(result.ok === false && result.kind, 'invalid-response');
  });

  test('statuses map to kinds, and the message never carries the token', async () => {
    for (const [status, kind] of [[401, 'unauthorized'], [403, 'forbidden'], [404, 'not-found'], [500, 'http']] as const) {
      const { client } = await clientFor((_request, response) => sendJson(response, status, { message: `bad ${TOKEN}` }));
      const result = await client.json('GET', '/x');
      assert.equal(result.ok, false);
      if (result.ok) continue;
      assert.equal(result.kind, kind);
      assert.equal(result.status, status);
      assert.ok(!result.detail.includes(TOKEN));
      assert.match(result.detail, /bad \*\*\*/);
    }
  });

  test('a connection error is a network result', async () => {
    const server = await startServer(() => undefined);
    await server.close();
    const client = createGithubClient({ token: TOKEN, baseUrl: server.url });
    const result = await client.json('GET', '/x');
    assert.equal(result.ok === false && result.kind, 'network');
    assert.ok(result.ok === false && !result.detail.includes(TOKEN));
  });

  test('a path that would leave the API host throws instead of sending the token', async () => {
    const { client, server } = await clientFor((_request, response) => sendJson(response, 200, {}));
    await assert.rejects(client.json('GET', '//evil.example/x'), /must stay on/);
    await assert.rejects(client.json('GET', 'relative'), /must stay on/);
    assert.equal(server.seen.length, 0);
  });

  test('client and token validation', () => {
    assert.throws(() => createGithubClient({ token: '' }), /token/);
    assert.throws(() => createGithubClient({ token: 'a b' }), /token/);
    assert.equal(tokenFromEnv({ GITHUB_TOKEN: ` ${TOKEN}\n` }), TOKEN);
    assert.throws(() => tokenFromEnv({}), /GITHUB_TOKEN is not set/);
    assert.throws(() => tokenFromEnv({ GITHUB_TOKEN: 'a b' }), (error) => error instanceof Error && !error.message.includes('a b'));
  });
});

describe('GitHub client rate limits', () => {
  test('a 429 with retry-after is waited out and retried', async () => {
    let calls = 0;
    const slept: number[] = [];
    const { client } = await clientFor((_request, response) => (++calls === 1 ? sendJson(response, 429, { message: 'slow down' }, { 'retry-after': '3' }) : sendJson(response, 200, { ok: 1 })), { sleep: async (ms) => void slept.push(ms) });
    assert.deepEqual(await client.json('GET', '/x'), { ok: true, status: 200, value: { ok: 1 } });
    assert.deepEqual(slept, [3000]);
  });

  test('a 403 with x-ratelimit-reset is waited out from the clock', async () => {
    let calls = 0;
    const slept: number[] = [];
    const reset = String(Math.floor(1_000_000 / 1000) + 10);
    const { client } = await clientFor((_request, response) => (++calls === 1 ? sendJson(response, 403, {}, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': reset }) : sendJson(response, 200, {})), { now: () => 1_000_000, sleep: async (ms) => void slept.push(ms) });
    assert.equal((await client.json('GET', '/x')).ok, true);
    assert.deepEqual(slept, [10_000]);
  });

  test('a wait longer than the cap, or too many limits in a row, is returned as rate-limited', async () => {
    const long = await clientFor((_request, response) => sendJson(response, 429, {}, { 'retry-after': '600' }), { maxRateLimitWaitMs: 1000 });
    const result = await long.client.json('GET', '/x');
    assert.deepEqual([result.ok === false && result.kind, result.ok === false && result.retryAfterMs], ['rate-limited', 600_000]);
    assert.equal(long.server.seen.length, 1);
    const always = await clientFor((_request, response) => sendJson(response, 429, {}, { 'retry-after': '1' }), { maxRetries: 2 });
    const again = await always.client.json('GET', '/x');
    assert.equal(again.ok === false && again.kind, 'rate-limited');
    assert.equal(always.server.seen.length, 3);
  });

  test('a plain 403 is forbidden, not a rate limit', async () => {
    const { client } = await clientFor((_request, response) => sendJson(response, 403, { message: 'no' }));
    const result = await client.json('GET', '/x');
    assert.equal(result.ok === false && result.kind, 'forbidden');
  });

  test('rateLimitWaitMs reads a retry-after date and falls back to a default', () => {
    const at = (status: number, headers: Record<string, string>): number | undefined => rateLimitWaitMs(new Response(null, { status, headers }), Date.parse('2026-01-01T00:00:00Z'));
    assert.equal(at(429, { 'retry-after': 'Thu, 01 Jan 2026 00:00:05 GMT' }), 5000);
    assert.equal(at(429, {}), 60_000);
    assert.equal(at(403, { 'x-ratelimit-remaining': '0' }), 60_000);
    assert.equal(at(429, { 'retry-after': 'garbage' }), 60_000);
    assert.equal(at(200, {}), undefined);
  });
});

describe('GitHub client downloads', () => {
  test('follows a redirect to another host without sending the token there', async () => {
    const other = await startServer((_request, response) => void response.writeHead(200).end('zip bytes'));
    servers.push(other);
    const { client, server } = await clientFor((request, response) => {
      if (request.url === '/artifact') return void response.writeHead(302, { Location: `${other.url}/blob` }).end();
      sendJson(response, 404, {});
    });
    const result = await client.download('/artifact', 1000);
    assert.deepEqual(result.ok && result.value.toString(), 'zip bytes');
    assert.equal(server.seen[0].headers.authorization, `Bearer ${TOKEN}`);
    assert.equal(other.seen.length, 1);
    assert.equal(other.seen[0].headers.authorization, undefined);
    assert.ok(!JSON.stringify(other.seen).includes(TOKEN));
  });

  test('a download over the limit, a redirect loop, a bad redirect and an error status are typed results', async () => {
    const big = await clientFor((_request, response) => void response.writeHead(200).end('x'.repeat(100)));
    const result = await big.client.download('/x', 10);
    assert.equal(result.ok === false && result.kind, 'too-large');
    const loop = await clientFor((_request, response) => void response.writeHead(302, { Location: '/again' }).end());
    const looped = await loop.client.download('/x', 10);
    assert.equal(looped.ok === false && looped.kind, 'invalid-response');
    const none = await clientFor((_request, response) => void response.writeHead(302).end());
    const noTarget = await none.client.download('/x', 10);
    assert.equal(noTarget.ok === false && noTarget.detail.includes('without a Location'), true);
    const odd = await clientFor((_request, response) => void response.writeHead(302, { Location: 'ftp://example.test/x' }).end());
    const refused = await odd.client.download('/x', 10);
    assert.equal(refused.ok === false && refused.kind, 'invalid-response');
    const gone = await clientFor((_request, response) => sendJson(response, 404, {}));
    const missing = await gone.client.download('/x', 10);
    assert.equal(missing.ok === false && missing.kind, 'not-found');
  });

  test('a download that hits a rate limit reports it', async () => {
    const { client } = await clientFor((_request, response) => sendJson(response, 429, {}, { 'retry-after': '9999' }));
    const result = await client.download('/x', 10);
    assert.equal(result.ok === false && result.kind, 'rate-limited');
  });
});
