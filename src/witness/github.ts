/**
 * A small GitHub REST client on `fetch`. Every call is a typed result, never a throw. The token is sent to the API
 * host only (a redirect to another host never gets it) and never appears in a result. A 403/429 rate limit is
 * waited out when the wait is short (`retry-after`, else `x-ratelimit-reset`), else it is returned with the wait.
 */

export type ApiErrorKind = 'network' | 'unauthorized' | 'forbidden' | 'not-found' | 'rate-limited' | 'http' | 'invalid-response' | 'too-large';

export interface ApiError {
  ok: false;
  kind: ApiErrorKind;
  status?: number;
  detail: string;
  /** For `rate-limited`: how long to wait before asking again. */
  retryAfterMs?: number;
}

export type ApiResult<T> = { ok: true; status: number; value: T } | ApiError;

export interface GithubClientOptions {
  token: string;
  baseUrl?: string;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /** Longest rate-limit wait the client sits out itself. */
  maxRateLimitWaitMs?: number;
  maxRetries?: number;
  requestTimeoutMs?: number;
}

export interface GithubClient {
  readonly baseUrl: string;
  /** A JSON request; the value is the parsed body (`undefined` for an empty one). */
  json(method: string, path: string, body?: unknown): Promise<ApiResult<unknown>>;
  /** A download that may redirect to another host; the token goes to the API host only. */
  download(path: string, maxBytes: number): Promise<ApiResult<Buffer>>;
}

/** The token from `GITHUB_TOKEN`; throws a message that never contains the value. */
export function tokenFromEnv(env: NodeJS.ProcessEnv = process.env): string {
  const token = env.GITHUB_TOKEN;
  if (typeof token !== 'string' || token.trim() === '') throw new Error('GITHUB_TOKEN is not set');
  if (/[\s\0]/.test(token.trim())) throw new Error('GITHUB_TOKEN holds whitespace; it is not a valid token');
  return token.trim();
}

const MAX_REDIRECTS = 3;
const DEFAULT_RATE_WAIT_MS = 60_000;

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** How long to wait when the response is a rate limit, else `undefined`. */
export function rateLimitWaitMs(response: Response, nowMs: number): number | undefined {
  const retryAfter = response.headers.get('retry-after');
  const remaining = response.headers.get('x-ratelimit-remaining');
  const limited = response.status === 429 || (response.status === 403 && (retryAfter !== null || remaining === '0'));
  if (!limited) return undefined;
  if (retryAfter !== null) {
    const seconds = /^\d+$/.test(retryAfter.trim()) ? Number(retryAfter) : (Date.parse(retryAfter) - nowMs) / 1000;
    if (Number.isFinite(seconds)) return Math.max(0, Math.ceil(seconds * 1000));
  }
  const reset = Number(response.headers.get('x-ratelimit-reset'));
  if (Number.isFinite(reset) && reset > 0) return Math.max(0, reset * 1000 - nowMs);
  return DEFAULT_RATE_WAIT_MS;
}

function fail(kind: ApiErrorKind, detail: string, status?: number, retryAfterMs?: number): ApiError {
  return { ok: false, kind, detail, ...(status === undefined ? {} : { status }), ...(retryAfterMs === undefined ? {} : { retryAfterMs }) };
}

function statusKind(status: number): ApiErrorKind {
  if (status === 401) return 'unauthorized';
  if (status === 403) return 'forbidden';
  return status === 404 ? 'not-found' : 'http';
}

async function readCapped(response: Response, maxBytes: number): Promise<Buffer | undefined> {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) return undefined;
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (response.body === null) return Buffer.alloc(0);
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > maxBytes) return undefined;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function dropBody(response: Response): Promise<void> {
  await response.body?.cancel().catch(() => undefined);
}

class HttpGithubClient implements GithubClient {
  readonly baseUrl: string;
  private readonly token: string;
  private readonly base: URL;
  private readonly doFetch: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;
  private readonly maxWait: number;
  private readonly maxRetries: number;
  private readonly timeout: number;

  constructor(options: GithubClientOptions) {
    const { token } = options;
    if (typeof token !== 'string' || token === '' || /[\s\0]/.test(token)) throw new TypeError('a GitHub token without whitespace is required');
    this.token = token;
    this.base = new URL(options.baseUrl ?? 'https://api.github.com');
    this.baseUrl = this.base.origin;
    this.doFetch = options.fetch ?? fetch;
    this.sleep = options.sleep ?? wait;
    this.now = options.now ?? Date.now;
    this.maxWait = options.maxRateLimitWaitMs ?? 120_000;
    this.maxRetries = options.maxRetries ?? 2;
    this.timeout = options.requestTimeoutMs ?? 30_000;
  }

  private redact(text: string): string {
    return text.replaceAll(this.token, '***');
  }

  private apiUrl(path: string): URL {
    const url = new URL(path, this.base);
    if (!path.startsWith('/') || url.origin !== this.base.origin) throw new TypeError(`GitHub path must stay on ${this.base.origin}: ${path}`);
    return url;
  }

  private headers(url: URL, extra: Record<string, string> = {}): Record<string, string> {
    const sent: Record<string, string> = { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'winshift-witness', ...extra };
    if (url.origin === this.base.origin) sent.Authorization = `Bearer ${this.token}`;
    return sent;
  }

  /** One request, retrying a short rate limit. The response body is unread. */
  private async send(url: URL, init: RequestInit): Promise<{ ok: true; response: Response } | ApiError> {
    for (let attempt = 0; ; attempt++) {
      let response: Response;
      try {
        response = await this.doFetch(url, { ...init, signal: AbortSignal.timeout(this.timeout) });
      } catch (error) {
        return fail('network', this.redact(`request to ${url.origin} failed: ${errorMessage(error)}`));
      }
      const waitMs = rateLimitWaitMs(response, this.now());
      if (waitMs === undefined) return { ok: true, response };
      await dropBody(response);
      if (attempt >= this.maxRetries || waitMs > this.maxWait) return fail('rate-limited', `rate limited by ${url.origin}; retry in ${waitMs} ms`, response.status, waitMs);
      await this.sleep(waitMs);
    }
  }

  private async errorOf(response: Response): Promise<ApiError> {
    let message = '';
    try {
      const body: unknown = JSON.parse((await response.text()).slice(0, 4000));
      const text = typeof body === 'object' && body !== null ? (body as { message?: unknown }).message : undefined;
      if (typeof text === 'string') message = `: ${text.slice(0, 200)}`;
    } catch {
      // the body was not JSON; the status is enough
    }
    return fail(statusKind(response.status), this.redact(`HTTP ${response.status}${message}`), response.status);
  }

  async json(method: string, path: string, body?: unknown): Promise<ApiResult<unknown>> {
    const url = this.apiUrl(path);
    const init: RequestInit = { method, headers: this.headers(url, body === undefined ? {} : { 'Content-Type': 'application/json' }), redirect: 'error' };
    if (body !== undefined) init.body = JSON.stringify(body);
    const sent = await this.send(url, init);
    if (!sent.ok) return sent;
    const { response } = sent;
    if (!response.ok) return this.errorOf(response);
    const text = await response.text();
    if (text === '') return { ok: true, status: response.status, value: undefined };
    try {
      return { ok: true, status: response.status, value: JSON.parse(text) };
    } catch {
      return fail('invalid-response', `HTTP ${response.status} body is not JSON`, response.status);
    }
  }

  /** The next hop of a redirect, or an error when it leaves http(s) or the redirect has no target. */
  private nextHop(response: Response, from: URL): URL | ApiError {
    const location = response.headers.get('location');
    if (location === null) return fail('invalid-response', `HTTP ${response.status} redirect without a Location header`, response.status);
    const url = new URL(location, from);
    const allowed = url.protocol === 'https:' || (url.protocol === 'http:' && this.base.protocol === 'http:');
    return allowed ? url : fail('invalid-response', `redirect to ${url.protocol} is not allowed`, response.status);
  }

  async download(path: string, maxBytes: number): Promise<ApiResult<Buffer>> {
    let url = this.apiUrl(path);
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const sent = await this.send(url, { method: 'GET', headers: this.headers(url), redirect: 'manual' });
      if (!sent.ok) return sent;
      const { response } = sent;
      if (response.status >= 300 && response.status < 400) {
        await dropBody(response);
        const next = this.nextHop(response, url);
        if (!(next instanceof URL)) return next;
        url = next;
        continue;
      }
      if (!response.ok) return this.errorOf(response);
      const bytes = await readCapped(response, maxBytes);
      return bytes === undefined ? fail('too-large', `download is over the limit of ${maxBytes} bytes`, response.status) : { ok: true, status: response.status, value: bytes };
    }
    return fail('invalid-response', `more than ${MAX_REDIRECTS} redirects`);
  }
}

export function createGithubClient(options: GithubClientOptions): GithubClient {
  return new HttpGithubClient(options);
}
