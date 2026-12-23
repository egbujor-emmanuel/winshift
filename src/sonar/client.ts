/**
 * Anonymous reads of the SonarQube Cloud Web API (public projects need no token, and none is ever sent). Every call is
 * a typed result, never a throw. A network failure is tried again after 30, 60 and 120 s; an HTTP error is returned as it is.
 */
import { pickAnalysis, pickMainBranch, parseGate, parseIssues } from './parse.ts';
import type { SonarAnalysis, SonarGate, SonarIssues } from './parse.ts';

export const SONAR_BASE_URL = 'https://sonarcloud.io';
const NETWORK_WAITS_SECONDS = [30, 60, 120];
const DEFAULT_DEADLINE_MS = 25 * 60_000;
const DEFAULT_INTERVAL_MS = 15_000;

export type SonarErrorKind = 'network' | 'not-found' | 'http' | 'invalid-response' | 'timeout';

export interface SonarError {
  ok: false;
  kind: SonarErrorKind;
  status?: number;
  detail: string;
}

export type SonarResult<T> = { ok: true; value: T } | SonarError;

export interface SonarClientOptions {
  /** Defaults to `https://sonarcloud.io`; tests point it at a local server. */
  baseUrl?: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /** Seconds before each retry after a network failure; empty for none. */
  retryWaitsSeconds?: readonly number[];
}

export interface AnalysisWait {
  /** The night's stop time (epoch ms): the wait never goes past it. */
  stopAt: number;
  /** How long to wait for the analysis; 25 minutes by default. */
  deadlineMs?: number;
  intervalMs?: number;
}

export interface SonarClient {
  readonly baseUrl: string;
  /**
   * Poll until the newest analysis of the main branch is the one of `revision`; `timeout` at the deadline. When the
   * revision is listed but no longer the newest, the main branch moved on and the result is an `http` error.
   */
  analysisFor(projectKey: string, revision: string, wait: AnalysisWait): Promise<SonarResult<SonarAnalysis>>;
  gate(projectKey: string, until?: number): Promise<SonarResult<SonarGate>>;
  /** The unresolved issues in the new code of the main branch. */
  newIssues(projectKey: string, until?: number): Promise<SonarResult<SonarIssues>>;
  /** `GET /api/components/show`: whether the project exists and is readable. */
  project(projectKey: string, until?: number): Promise<SonarResult<{ key: string }>>;
  /** `GET /api/project_branches/list`: the name of the main branch (the one with `isMain`), checked against `SONAR_BRANCH`. */
  mainBranch(projectKey: string, until?: number): Promise<SonarResult<string>>;
  projectUrl(projectKey: string): string;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function failure(status: number): SonarError {
  const kind = status === 404 ? 'not-found' : 'http';
  return { ok: false, kind, status, detail: `HTTP ${status}` };
}

/** The revision of the first (newest) analysis in a `project_analyses/search` answer, if it has one. */
function newestRevision(value: unknown): string | undefined {
  const list = typeof value === 'object' && value !== null ? (value as { analyses?: unknown }).analyses : undefined;
  const first: unknown = Array.isArray(list) ? list[0] : undefined;
  const revision = typeof first === 'object' && first !== null ? (first as { revision?: unknown }).revision : undefined;
  return typeof revision === 'string' ? revision : undefined;
}

/** Not there yet: the project or its analysis may still be on the way. */
function notYet(error: SonarError): boolean {
  return error.kind === 'not-found' || (error.kind === 'http' && (error.status ?? 0) >= 500);
}

class HttpSonarClient implements SonarClient {
  readonly baseUrl: string;
  private readonly fetchFn: typeof fetch;
  private readonly timeoutMs: number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;
  private readonly waits: readonly number[];

  constructor(options: SonarClientOptions) {
    this.baseUrl = new URL(options.baseUrl ?? SONAR_BASE_URL).origin;
    this.fetchFn = options.fetch ?? fetch;
    this.timeoutMs = options.timeoutMs ?? 30_000;
    this.sleep = options.sleep ?? ((ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
    this.now = options.now ?? Date.now;
    this.waits = options.retryWaitsSeconds ?? NETWORK_WAITS_SECONDS;
  }

  private async once(path: string, params: Record<string, string>): Promise<SonarResult<unknown>> {
    const url = new URL(path, this.baseUrl);
    for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);
    let response: Response;
    try {
      response = await this.fetchFn(url, { method: 'GET', headers: { accept: 'application/json' }, signal: AbortSignal.timeout(this.timeoutMs) });
    } catch (error) {
      return { ok: false, kind: 'network', detail: message(error) };
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      return failure(response.status);
    }
    try {
      return { ok: true, value: await response.json() };
    } catch (error) {
      return { ok: false, kind: 'invalid-response', status: response.status, detail: `the answer is not JSON: ${message(error)}` };
    }
  }

  /** `once`, tried again after a network failure while the waits and `until` allow. */
  private async get(path: string, params: Record<string, string>, until = Number.POSITIVE_INFINITY): Promise<SonarResult<unknown>> {
    for (let attempt = 0; ; attempt++) {
      const result = await this.once(path, params);
      const wait = this.waits[attempt];
      if (result.ok || result.kind !== 'network' || wait === undefined || this.now() + wait * 1000 > until) return result;
      await this.sleep(wait * 1000);
    }
  }

  async analysisFor(projectKey: string, revision: string, wait: AnalysisWait): Promise<SonarResult<SonarAnalysis>> {
    const deadline = Math.min(this.now() + (wait.deadlineMs ?? DEFAULT_DEADLINE_MS), wait.stopAt);
    let last = 'no analysis was listed';
    for (;;) {
      const listed = await this.get('/api/project_analyses/search', { project: projectKey, ps: '20' }, deadline);
      if (!listed.ok && !notYet(listed)) return listed;
      if (listed.ok) {
        const found = pickAnalysis(listed.value, revision);
        if (found !== undefined && newestRevision(listed.value) === revision) return { ok: true, value: found };
        if (found !== undefined) return { ok: false, kind: 'http', detail: `the main branch moved on past ${revision.slice(0, 7)}: its gate no longer describes this fix` };
      } else {
        last = `the last answer was ${listed.detail}`;
      }
      const left = deadline - this.now();
      if (left <= 0) return { ok: false, kind: 'timeout', detail: `no analysis of ${revision.slice(0, 7)} on the main branch of ${projectKey} appeared before the deadline (${last})` };
      await this.sleep(Math.min(wait.intervalMs ?? DEFAULT_INTERVAL_MS, left));
    }
  }

  async gate(projectKey: string, until?: number): Promise<SonarResult<SonarGate>> {
    const answer = await this.get('/api/qualitygates/project_status', { projectKey }, until);
    if (!answer.ok) return answer;
    const gate = parseGate(answer.value);
    return gate === undefined ? { ok: false, kind: 'invalid-response', detail: 'the quality gate answer has no status' } : { ok: true, value: gate };
  }

  async newIssues(projectKey: string, until?: number): Promise<SonarResult<SonarIssues>> {
    const params = { componentKeys: projectKey, inNewCodePeriod: 'true', resolved: 'false', ps: '100' };
    const answer = await this.get('/api/issues/search', params, until);
    if (!answer.ok) return answer;
    const issues = parseIssues(answer.value, projectKey);
    return issues === undefined ? { ok: false, kind: 'invalid-response', detail: 'the issues answer has no issues list' } : { ok: true, value: issues };
  }

  async project(projectKey: string, until?: number): Promise<SonarResult<{ key: string }>> {
    const answer = await this.get('/api/components/show', { component: projectKey }, until);
    return answer.ok ? { ok: true, value: { key: projectKey } } : answer;
  }

  async mainBranch(projectKey: string, until?: number): Promise<SonarResult<string>> {
    const answer = await this.get('/api/project_branches/list', { project: projectKey }, until);
    if (!answer.ok) return answer;
    const name = pickMainBranch(answer.value);
    return name === undefined ? { ok: false, kind: 'invalid-response', detail: 'the branches answer has no main branch with a valid name' } : { ok: true, value: name };
  }

  projectUrl(projectKey: string): string {
    const url = new URL('/dashboard', this.baseUrl);
    url.searchParams.set('id', projectKey);
    return url.href;
  }
}

export function createSonarClient(options: SonarClientOptions = {}): SonarClient {
  return new HttpSonarClient(options);
}
