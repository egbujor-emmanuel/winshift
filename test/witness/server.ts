/** A local `node:http` server that plays the GitHub API (and a second host for redirects). No test touches the network. */
import { createServer } from 'node:http';
import type { IncomingHttpHeaders, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface Seen {
  method: string;
  url: string;
  headers: IncomingHttpHeaders;
  body: string;
}

export interface TestServer {
  url: string;
  seen: Seen[];
  close(): Promise<void>;
}

export type Handler = (request: Seen, response: ServerResponse) => void;

export async function startServer(handler: Handler): Promise<TestServer> {
  const seen: Seen[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const item = { method: request.method ?? '', url: request.url ?? '', headers: request.headers, body: Buffer.concat(chunks).toString('utf8') };
      seen.push(item);
      handler(item, response);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    seen,
    close: () => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }),
  };
}

export function sendJson(response: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  response.writeHead(status, { 'Content-Type': 'application/json', ...headers });
  response.end(JSON.stringify(body));
}

export interface FakeGithubOptions {
  /** The login the token belongs to. */
  me?: string;
  /** Does our fork exist at the start? */
  forkExists?: boolean;
  /** After the fork is created, this many GETs of it answer 404 before it appears. */
  forkLagPolls?: number;
  actionsEnabled?: boolean;
  /** The statuses `GET .../actions/runs` reports on successive polls (the last one repeats); `none` is an empty list. */
  runStatuses?: readonly ('none' | 'queued' | 'in_progress' | 'completed')[];
  /** The zip served for the artifact; when absent the run has no artifact. */
  artifactZip?: Buffer;
  /** Where the artifact download redirects to. */
  redirectUrl?: string;
  headSha?: string;
}

export type FakePull = Record<string, unknown> & { number: number; head: { ref: unknown } };

export interface FakeGithub {
  server: TestServer;
  state: { forkExists: boolean; actionsEnabled: boolean; runPolls: number; forkGets: number; headSha: string; heads: Set<string>; pulls: FakePull[]; comments: Array<{ issue: number; body: string }> };
}

/** Routes for the calls the Witness makes, for the repository `upstream-owner/widgets`. */
export async function startFakeGithub(options: FakeGithubOptions = {}): Promise<FakeGithub> {
  const me = options.me ?? 'bot';
  const state = { forkExists: options.forkExists ?? false, actionsEnabled: options.actionsEnabled ?? false, runPolls: 0, forkGets: 0, createdAt: -1, headSha: options.headSha ?? 'a'.repeat(40), heads: new Set<string>(), pulls: [] as FakePull[], comments: [] as Array<{ issue: number; body: string }> };
  const forkBody = { full_name: `${me}/widgets`, fork: true, default_branch: 'main', parent: { full_name: 'upstream-owner/widgets' } };
  const statuses = options.runStatuses ?? ['completed'];
  const server = await startServer((request, response) => {
    const [path = ''] = request.url.split('?');
    if (path === '/user') return sendJson(response, 200, { login: me });
    if (path === `/repos/${me}/widgets` && request.method === 'GET') {
      state.forkGets++;
      const lag = options.forkLagPolls ?? 0;
      const visible = state.forkExists && (state.createdAt < 0 || state.forkGets - state.createdAt > lag);
      return visible ? sendJson(response, 200, forkBody) : sendJson(response, 404, { message: 'Not Found' });
    }
    if (path === '/repos/upstream-owner/widgets/forks' && request.method === 'POST') {
      state.forkExists = true;
      state.createdAt = state.forkGets;
      return sendJson(response, 202, forkBody);
    }
    if (path === `/repos/${me}/widgets/pulls`) {
      if (request.method === 'POST') {
        const sent = JSON.parse(request.body) as Record<string, unknown>;
        const number = state.pulls.length + 1;
        const pull: FakePull = { number, html_url: `https://github.com/${me}/widgets/pull/${number}`, state: 'open', draft: sent.draft, title: sent.title, body: sent.body, head: { ref: sent.head }, base: { ref: sent.base } };
        state.pulls.push(pull);
        return sendJson(response, 201, pull);
      }
      const wanted = new URLSearchParams(request.url.split('?')[1] ?? '').get('head') ?? '';
      return sendJson(response, 200, state.pulls.filter((pull) => `${me}:${String(pull.head.ref)}` === wanted));
    }
    const commentsOf = new RegExp(`^/repos/${me}/widgets/issues/(\\d+)/comments$`).exec(path);
    if (commentsOf !== null) {
      const issue = Number(commentsOf[1]);
      if (request.method === 'POST') {
        const sent = JSON.parse(request.body) as { body: string };
        state.comments.push({ issue, body: sent.body });
        return sendJson(response, 201, { id: state.comments.length, body: sent.body });
      }
      return sendJson(response, 200, state.comments.filter((comment) => comment.issue === issue));
    }
    if (path === `/repos/${me}/widgets/actions/permissions`) {
      if (request.method === 'PUT') {
        state.actionsEnabled = true;
        response.writeHead(204).end();
        return;
      }
      return sendJson(response, 200, { enabled: state.actionsEnabled, allowed_actions: 'all' });
    }
    if (path === `/repos/${me}/widgets/actions/runs`) {
      const status = statuses[Math.min(state.runPolls++, statuses.length - 1)];
      const asked = new URLSearchParams(request.url.split('?')[1] ?? '').get('head_sha') ?? '';
      // GitHub runs the workflow of every pushed commit: a commit in `heads` has its own run, any other gets `headSha`.
      const run = { id: 77, status, conclusion: status === 'completed' ? 'success' : null, head_sha: state.heads.has(asked) ? asked : state.headSha, path: '.github/workflows/winshift-witness.yml' };
      return sendJson(response, 200, { workflow_runs: status === 'none' ? [] : [run] });
    }
    if (path === `/repos/${me}/widgets/actions/runs/77/artifacts`) {
      const artifacts = options.artifactZip === undefined ? [] : [{ id: 9, name: 'winshift-witness', expired: false }];
      return sendJson(response, 200, { artifacts });
    }
    if (path === `/repos/${me}/widgets/actions/artifacts/9/zip`) {
      const target = options.redirectUrl ?? `${server.url}/blob/9`;
      response.writeHead(302, { Location: target }).end();
      return;
    }
    if (path === '/blob/9') {
      response.writeHead(200, { 'Content-Type': 'application/zip' }).end(options.artifactZip);
      return;
    }
    sendJson(response, 404, { message: 'Not Found' });
  });
  return { server, state };
}
