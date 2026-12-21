/**
 * Our fork of a patient project. Check first, then act: an existing fork is reused, Actions is switched on only when
 * it is off (a new fork starts with Actions disabled).
 */
import type { ApiResult, GithubClient } from './github.ts';
import { parseRepoName } from './repo-name.ts';

export interface Fork {
  fullName: string;
  defaultBranch: string;
  /** True when this call created the fork. */
  created: boolean;
}

export type ForkResult = { ok: true; fork: Fork } | { ok: false; step: 'user' | 'fork' | 'actions'; detail: string };

export interface ForkOptions {
  /** How long to wait for a new fork to answer. */
  deadlineMs?: number;
  pollMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

type ForkFailure = Extract<ForkResult, { ok: false }>;
type Step = ForkFailure['step'];

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function failed(step: Step, result: Extract<ApiResult<unknown>, { ok: false }>): ForkFailure {
  return { ok: false, step, detail: `${result.kind}: ${result.detail}` };
}

async function currentUser(client: GithubClient): Promise<{ ok: true; login: string } | ForkFailure> {
  const result = await client.json('GET', '/user');
  if (!result.ok) return failed('user', result);
  const login = isObject(result.value) ? result.value.login : undefined;
  if (typeof login !== 'string' || !/^[A-Za-z0-9-]{1,39}$/.test(login)) return { ok: false, step: 'user', detail: 'GET /user returned no valid login' };
  return { ok: true, login };
}

function describe(value: unknown, upstream: string): Fork | string {
  if (!isObject(value) || typeof value.full_name !== 'string') return 'the repository answer has no full_name';
  const branch = typeof value.default_branch === 'string' && value.default_branch !== '' ? value.default_branch : 'main';
  const parent = isObject(value.parent) ? value.parent.full_name : undefined;
  const sameRepo = value.full_name.toLowerCase() === upstream.toLowerCase();
  const forkOfUpstream = value.fork === true && typeof parent === 'string' && parent.toLowerCase() === upstream.toLowerCase();
  if (!sameRepo && !forkOfUpstream) return `${value.full_name} exists but is not a fork of ${upstream}`;
  return { fullName: value.full_name, defaultBranch: branch, created: false };
}

async function waitForFork(client: GithubClient, path: string, upstream: string, options: ForkOptions): Promise<ForkResult> {
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const deadline = now() + (options.deadlineMs ?? 120_000);
  for (;;) {
    const result = await client.json('GET', path);
    if (result.ok) {
      const fork = describe(result.value, upstream);
      return typeof fork === 'string' ? { ok: false, step: 'fork', detail: fork } : { ok: true, fork: { ...fork, created: true } };
    }
    if (result.kind !== 'not-found') return failed('fork', result);
    if (now() >= deadline) return { ok: false, step: 'fork', detail: 'the new fork did not answer before the deadline' };
    await sleep(options.pollMs ?? 2000);
  }
}

/** Find our fork of `upstream`, or create it and wait until it answers. */
export async function findOrCreateFork(client: GithubClient, upstream: string, options: ForkOptions = {}): Promise<ForkResult> {
  const { owner, repo, fullName } = parseRepoName(upstream);
  const user = await currentUser(client);
  if (!user.ok) return user;
  const path = `/repos/${user.login}/${repo}`;
  const existing = await client.json('GET', path);
  if (existing.ok) {
    const fork = describe(existing.value, fullName);
    return typeof fork === 'string' ? { ok: false, step: 'fork', detail: fork } : { ok: true, fork };
  }
  if (existing.kind !== 'not-found') return failed('fork', existing);
  const created = await client.json('POST', `/repos/${owner}/${repo}/forks`, { default_branch_only: true });
  if (!created.ok) return failed('fork', created);
  return waitForFork(client, path, fullName, options);
}

/** Turn Actions on for the fork when it is off. Returns whether this call changed it. */
export async function enableActions(client: GithubClient, forkName: string): Promise<{ ok: true; changed: boolean } | ForkFailure> {
  const { fullName } = parseRepoName(forkName);
  const path = `/repos/${fullName}/actions/permissions`;
  const current = await client.json('GET', path);
  if (current.ok && isObject(current.value) && current.value.enabled === true && current.value.allowed_actions === 'all') return { ok: true, changed: false };
  if (!current.ok && current.kind !== 'not-found') return failed('actions', current);
  const put = await client.json('PUT', path, { enabled: true, allowed_actions: 'all' });
  return put.ok ? { ok: true, changed: true } : failed('actions', put);
}

/** The fork, with Actions enabled. */
export async function ensureFork(client: GithubClient, upstream: string, options: ForkOptions = {}): Promise<ForkResult> {
  const found = await findOrCreateFork(client, upstream, options);
  if (!found.ok) return found;
  const actions = await enableActions(client, found.fork.fullName);
  return actions.ok ? found : actions;
}
