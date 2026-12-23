import assert from 'node:assert/strict';
import { appendFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { startViewServer } from '../../src/view/server.ts';
import type { ViewServer } from '../../src/view/server.ts';

const LINE_1 = '{"ts":"2026-12-22T20:00:00.000Z","seq":1,"kind":"night.start"}';
const LINE_2 = '{"ts":"2026-12-22T20:00:01.000Z","seq":2,"kind":"heartbeat"}';
const LINE_3 = '{"ts":"2026-12-22T20:00:02.000Z","seq":3,"kind":"night.end"}';

let dir = '';
let server: ViewServer;
const extra: ViewServer[] = [];

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'winshift-view-'));
  await writeFile(join(dir, 'events.jsonl'), `${LINE_1}\n${LINE_2}\n`);
  server = await startViewServer({ runDir: dir, port: 0, html: '<!doctype html><title>board</title>', pollMs: 20 });
});

after(async () => {
  await server.close();
  for (const other of extra) await other.close();
  await rm(dir, { recursive: true, force: true });
});

function raw(port: number, path: string, options: { host?: string; method?: string } = {}): Promise<{ status: number; headers: Record<string, unknown>; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, method: options.method ?? 'GET', headers: options.host === undefined ? {} : { Host: options.host } }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => (body += chunk));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

/** Reads an SSE stream until `done` is satisfied, or fails after `ms`. */
function stream(port: number, done: (text: string) => boolean, ms = 3000): Promise<string> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path: '/events' }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => {
        text += chunk;
        if (done(text)) {
          clearTimeout(timer);
          req.destroy();
          resolve(text);
        }
      });
    });
    const timer = setTimeout(() => {
      req.destroy();
      reject(new Error('stream did not deliver in time'));
    }, ms);
    req.on('error', (error) => {
      if ((error as NodeJS.ErrnoException).code !== 'ECONNRESET') reject(error);
    });
    req.end();
  });
}

describe('the view server', () => {
  test('binds to 127.0.0.1 and serves the page with its security headers', async () => {
    assert.equal(server.address, '127.0.0.1');
    assert.match(server.url, /^http:\/\/127\.0\.0\.1:\d+\/$/);
    const page = await raw(server.port, '/');
    assert.equal(page.status, 200);
    assert.match(String(page.headers['content-type']), /^text\/html/);
    assert.match(page.body, /<title>board<\/title>/);
    assert.equal(page.headers['x-content-type-options'], 'nosniff');
    assert.equal(page.headers['content-security-policy'], "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'");
    assert.equal((await raw(server.port, '/?x=1')).status, 200);
  });

  test('every other path is 404, and traversal never reaches the file system', async () => {
    for (const path of ['/../package.json', '/%2e%2e/package.json', '/events.jsonl/../x', '/package.json', '/events/', '/index.html', '//', '/events.jsonl/x']) {
      const res = await raw(server.port, path);
      assert.equal(res.status, 404, path);
      assert.doesNotMatch(res.body, /winshift/i, path);
    }
  });

  test('only GET, and only for our own host name', async () => {
    assert.equal((await raw(server.port, '/', { method: 'POST' })).status, 405);
    assert.equal((await raw(server.port, '/', { host: 'evil.example' })).status, 403);
    assert.equal((await raw(server.port, '/', { host: `localhost:${server.port}` })).status, 200);
  });

  test('/events.jsonl is the file as it is', async () => {
    const res = await raw(server.port, '/events.jsonl');
    assert.equal(res.status, 200);
    assert.equal(res.body, `${LINE_1}\n${LINE_2}\n`);
  });

  test('/events streams the existing lines, then a line appended later, and holds back a half-written line', async () => {
    const first = await stream(server.port, (text) => text.includes(LINE_2));
    assert.ok(first.includes(`data: ${LINE_1}\n\n`) && first.includes(`data: ${LINE_2}\n\n`));
    const half = LINE_3.slice(0, 30);
    const seen = stream(server.port, (text) => text.includes(LINE_3));
    await appendFile(join(dir, 'events.jsonl'), half);
    await new Promise((resolve) => setTimeout(resolve, 100));
    await appendFile(join(dir, 'events.jsonl'), `${LINE_3.slice(30)}\n`);
    const text = await seen;
    assert.ok(!text.includes(half) || text.includes(LINE_3), 'the partial line is never sent on its own');
    assert.ok(text.indexOf(`data: ${LINE_3}\n\n`) > text.indexOf(`data: ${LINE_2}\n\n`));
  });

  test('a line that is not a JSON object is not sent', async () => {
    const other = await mkdtemp(join(tmpdir(), 'winshift-view-bad-'));
    await writeFile(join(other, 'events.jsonl'), `not json\n[1]\n${LINE_1}\n\n`);
    const second = await startViewServer({ runDir: other, port: 0, html: 'x', pollMs: 20 });
    extra.push(second);
    const text = await stream(second.port, (got) => got.includes(LINE_1));
    assert.ok(!text.includes('not json') && !text.includes('data: [1]'));
    await rm(other, { recursive: true, force: true });
  });

  test('a night that has not started: the stream waits for the file to appear', async () => {
    const other = await mkdtemp(join(tmpdir(), 'winshift-view-wait-'));
    const second = await startViewServer({ runDir: other, port: 0, html: 'x', pollMs: 20 });
    extra.push(second);
    assert.equal((await raw(second.port, '/events.jsonl')).body, '');
    const seen = stream(second.port, (text) => text.includes(LINE_1));
    await new Promise((resolve) => setTimeout(resolve, 80));
    await writeFile(join(other, 'events.jsonl'), `${LINE_1}\r\n`);
    assert.ok((await seen).includes(`data: ${LINE_1}\n\n`));
    await rm(other, { recursive: true, force: true });
  });

  test('a ping comment keeps the stream alive', async () => {
    const other = await mkdtemp(join(tmpdir(), 'winshift-view-ping-'));
    const second = await startViewServer({ runDir: other, port: 0, html: 'x', pingMs: 30 });
    extra.push(second);
    assert.match(await stream(second.port, (text) => text.includes(': ping')), /: ping\n\n/);
    await rm(other, { recursive: true, force: true });
  });

  test('a port in use is a clear error', async () => {
    await assert.rejects(startViewServer({ runDir: dir, port: server.port, html: 'x' }), /already in use.*--port/);
  });
});
