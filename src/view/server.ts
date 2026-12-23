/** The `winshift view` server: `node:http` on 127.0.0.1, three paths, and nothing from the URL ever reaches the file system. */
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { errorCode } from '../durable/atomic-file.ts';
import { followLines } from './follow.ts';
import { readIndexHtml } from './page.ts';

const CSP = "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'";
const HOST = '127.0.0.1';

export interface ViewServerOptions {
  /** The run folder whose events.jsonl is shown; it need not exist yet. */
  runDir: string;
  /** 0 picks a free port. */
  port: number;
  /** The page to serve; read from `src/view/dist/index.html` when absent. */
  html?: string;
  /** How often the events file is checked, 500 ms by default. */
  pollMs?: number;
  /** The `: ping` comment interval, 15 s by default. */
  pingMs?: number;
}

export interface ViewServer {
  url: string;
  port: number;
  address: string;
  close(): Promise<void>;
}

interface Context {
  html: string;
  eventsFile: string;
  pollMs: number;
  pingMs: number;
  port: number;
}

function sendText(res: ServerResponse, status: number, message: string, extra: Record<string, string> = {}): void {
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff', ...extra });
  res.end(`${message}\n`);
}

function isJsonObject(line: string): boolean {
  try {
    const value: unknown = JSON.parse(line);
    return typeof value === 'object' && value !== null && !Array.isArray(value);
  } catch {
    return false;
  }
}

/** Server-Sent Events: every line of the file, then each new one. A line that is not a JSON object is not sent. */
function streamEvents(ctx: Context, res: ServerResponse): void {
  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' });
  res.on('error', () => undefined);
  res.write(': connected\n\n');
  const follower = followLines(ctx.eventsFile, (line) => { if (isJsonObject(line)) res.write(`data: ${line}\n\n`); }, { pollMs: ctx.pollMs });
  const ping = setInterval(() => res.write(': ping\n\n'), ctx.pingMs);
  res.on('close', () => {
    follower.stop();
    clearInterval(ping);
  });
}

async function sendEventsFile(ctx: Context, res: ServerResponse): Promise<void> {
  let body = '';
  try {
    body = await readFile(ctx.eventsFile, 'utf8');
  } catch (error) {
    if (errorCode(error) !== 'ENOENT') throw error;
  }
  res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(body);
}

function sendPage(ctx: Context, res: ServerResponse): void {
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': CSP, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' });
  res.end(ctx.html);
}

/** A page on another host name (DNS rebinding) is refused. */
function hostAllowed(host: string | undefined, port: number): boolean {
  return host === `${HOST}:${port}` || host === `localhost:${port}`;
}

function route(ctx: Context, req: IncomingMessage, res: ServerResponse): void {
  const path = (req.url ?? '').split('?')[0];
  if (!hostAllowed(req.headers.host, ctx.port)) return sendText(res, 403, 'forbidden host');
  if (path !== '/' && path !== '/events' && path !== '/events.jsonl') return sendText(res, 404, 'not found');
  if (req.method !== 'GET') return sendText(res, 405, 'method not allowed', { Allow: 'GET' });
  if (path === '/') return sendPage(ctx, res);
  if (path === '/events') return streamEvents(ctx, res);
  sendEventsFile(ctx, res).catch(() => sendText(res, 500, 'cannot read the events file'));
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections();
  });
}

function listenError(error: unknown, port: number): Error {
  if (errorCode(error) === 'EADDRINUSE') return new Error(`port ${port} is already in use: pass another one with --port <n>`);
  return error instanceof Error ? error : new Error(String(error));
}

export async function startViewServer(options: ViewServerOptions): Promise<ViewServer> {
  const ctx: Context = { html: options.html ?? (await readIndexHtml()), eventsFile: join(options.runDir, 'events.jsonl'), pollMs: options.pollMs ?? 500, pingMs: options.pingMs ?? 15_000, port: 0 };
  const server = createServer((req, res) => route(ctx, req, res));
  return new Promise((resolve, reject) => {
    server.on('error', (error) => reject(listenError(error, options.port)));
    server.listen(options.port, HOST, () => {
      const { port, address } = server.address() as AddressInfo;
      ctx.port = port;
      resolve({ url: `http://${HOST}:${port}/`, port, address, close: () => closeServer(server) });
    });
  });
}
