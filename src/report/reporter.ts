/**
 * The Reporter: for an accepted cluster, push `winshift/<cluster-id>` to our fork and open a DRAFT pull request there,
 * base = the fork's default branch. Never against the upstream repository (`assertOwnFork` refuses it and refuses a
 * fork the authenticated user does not own) and never merged: nothing here calls a merge endpoint.
 * Each side effect checks the world first (the remote branch, the open pull requests) and is journaled on top of that,
 * so a re-run after a crash neither pushes nor opens twice.
 */
import { resolve } from 'node:path';
import type { JsonValue } from '@future-agi/omega-core';
import { runSideEffects } from '../durable/journal.ts';
import type { SideEffectStep } from '../durable/journal.ts';
import { fixBranchName } from '../fix/worktree.ts';
import { findOrCreateFork } from '../witness/fork.ts';
import type { ForkOptions } from '../witness/fork.ts';
import { git, tokenEnvironment } from '../witness/git.ts';
import type { GithubClient } from '../witness/github.ts';
import { isFullSha, parseRepoName } from '../witness/repo-name.ts';

export interface ReporterFork {
  fullName: string;
  defaultBranch: string;
  login: string;
}

export interface ReporterInput {
  client: GithubClient;
  /** `owner/repo` of the patient project. */
  upstream: string;
  /** The clone that holds the fix branch. */
  repoDir: string;
  journalDir: string;
  clusterId: string;
  /** Must be `winshift/<clusterId>`. */
  branch: string;
  headSha: string;
  /** Title and body, once the fork is known (the body links the Linux run on it). */
  compose: (fork: ReporterFork) => Promise<{ title: string; body: string }>;
  /** A new epoch per night: a failed step is not retried inside one epoch. */
  epochId?: string;
  token?: string;
  /** Tests push to a local bare repository. */
  pushUrl?: string;
  fork?: ForkOptions;
  takeOver?: boolean;
}

export type ReporterResult =
  | { ok: true; url: string; number: number; fork: string; created: boolean; updated: boolean; updateError?: string }
  | { ok: false; step: string; detail: string };

/** Refuse anything but a fork the authenticated user owns, and the upstream repository itself. */
export function assertOwnFork(login: string, forkName: string, upstream: string): void {
  const fork = parseRepoName(forkName);
  const target = parseRepoName(upstream);
  if (fork.fullName.toLowerCase() === target.fullName.toLowerCase()) throw new Error(`refusing to open a pull request against the upstream repository ${target.fullName}`);
  if (fork.owner.toLowerCase() !== login.toLowerCase()) throw new Error(`refusing to open a pull request on ${fork.fullName}: its owner is not the authenticated user ${login}`);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function fail(detail: string): never {
  throw new Error(detail);
}

export async function loginOf(client: GithubClient): Promise<string> {
  const me = await client.json('GET', '/user');
  if (!me.ok) return fail(`GET /user: ${me.kind}: ${me.detail}`);
  const login = isObject(me.value) ? me.value.login : undefined;
  return typeof login === 'string' && /^[A-Za-z0-9-]{1,39}$/.test(login) ? login : fail('GET /user returned no valid login');
}

async function forkStep(input: ReporterInput): Promise<ReporterFork> {
  const login = await loginOf(input.client);
  const found = await findOrCreateFork(input.client, input.upstream, input.fork);
  if (!found.ok) return fail(`${found.step}: ${found.detail}`);
  assertOwnFork(login, found.fork.fullName, input.upstream);
  return { fullName: found.fork.fullName, defaultBranch: found.fork.defaultBranch, login };
}

/** Push the accepted head to the fork unless the fork already has exactly it. */
export async function pushStep(input: Pick<ReporterInput, 'repoDir' | 'branch' | 'headSha' | 'pushUrl' | 'token'>, fork: Pick<ReporterFork, 'fullName'>): Promise<{ pushed: boolean }> {
  const url = input.pushUrl ?? `https://github.com/${fork.fullName}.git`;
  const opts = { cwd: resolve(input.repoDir), ...(input.token === undefined ? {} : { token: input.token }) };
  const local = await git(['rev-parse', '--verify', `refs/heads/${input.branch}^{commit}`], opts);
  if (local !== input.headSha) return fail(`branch ${input.branch} is at ${local.slice(0, 7)}, not the accepted ${input.headSha.slice(0, 7)}`);
  const env = tokenEnvironment(input.token, url);
  const [remote] = (await git(['ls-remote', url, `refs/heads/${input.branch}`], { ...opts, env })).split(/\s+/);
  if (remote === input.headSha) return { pushed: false };
  const lease = remote !== undefined && isFullSha(remote) ? [`--force-with-lease=refs/heads/${input.branch}:${remote}`] : [];
  await git(['push', ...lease, url, `${input.headSha}:refs/heads/${input.branch}`], { ...opts, env });
  return { pushed: true };
}

function pullOf(value: unknown): { url: string; number: number } | undefined {
  if (!isObject(value) || typeof value.html_url !== 'string' || !Number.isSafeInteger(value.number)) return undefined;
  return { url: value.html_url, number: value.number as number };
}

type PullOutcome = {
  url: string;
  number: number;
  created: boolean;
  updated: boolean;
  updateError?: string;
};

/** Bring an open pull request's title and body up to the head just pushed; the draft state is left alone. A failure is reported, never thrown. */
async function updatePull(input: ReporterInput, fork: ReporterFork, known: { url: string; number: number }): Promise<PullOutcome> {
  try {
    const { title, body } = await input.compose(fork);
    const patched = await input.client.json('PATCH', `/repos/${fork.fullName}/pulls/${known.number}`, { title, body });
    if (patched.ok) return { ...known, created: false, updated: true };
    return { ...known, created: false, updated: false, updateError: `${patched.kind}: ${patched.detail}` };
  } catch (error) {
    return { ...known, created: false, updated: false, updateError: `compose: ${error instanceof Error ? error.message : String(error)}` };
  }
}

/** The open pull request from our branch (its description refreshed), or a new draft. */
async function pullStep(input: ReporterInput, fork: ReporterFork): Promise<PullOutcome> {
  const path = `/repos/${fork.fullName}/pulls`;
  const open = await input.client.json('GET', `${path}?state=open&head=${encodeURIComponent(`${fork.login}:${input.branch}`)}`);
  if (!open.ok) return fail(`listing pull requests: ${open.kind}: ${open.detail}`);
  const existing = Array.isArray(open.value) ? open.value.find((item) => isObject(item) && isObject(item.head) && item.head.ref === input.branch) : undefined;
  const known = pullOf(existing);
  if (known !== undefined) return updatePull(input, fork, known);
  const { title, body } = await input.compose(fork);
  const made = await input.client.json('POST', path, { title, body, head: input.branch, base: fork.defaultBranch, draft: true });
  if (!made.ok) return fail(`opening the pull request: ${made.kind}: ${made.detail}`);
  const pull = pullOf(made.value);
  return pull === undefined ? fail('the pull request answer has no html_url and number') : { ...pull, created: true, updated: false };
}

function forkOf(prior: Readonly<Record<string, JsonValue>>): ReporterFork {
  const fork = prior.fork;
  if (isObject(fork) && typeof fork.fullName === 'string' && typeof fork.defaultBranch === 'string' && typeof fork.login === 'string') return { fullName: fork.fullName, defaultBranch: fork.defaultBranch, login: fork.login };
  return fail('the fork step left no result');
}

function steps(input: ReporterInput): SideEffectStep[] {
  return [
    { stepId: 'fork', handler: async () => ({ result: { ...(await forkStep(input)) } }) },
    { stepId: 'push', handler: async ({ priorResults }) => ({ result: await pushStep(input, forkOf(priorResults)) }) },
    { stepId: 'pull', handler: async ({ priorResults }) => ({ result: await pullStep(input, forkOf(priorResults)) }) },
  ];
}

/** Open (or find) the draft pull request of an accepted cluster. Never throws for a GitHub or git problem. */
export async function openDraftPr(input: ReporterInput): Promise<ReporterResult> {
  const { fullName } = parseRepoName(input.upstream);
  if (!isFullSha(input.headSha)) return { ok: false, step: 'input', detail: 'the accepted head must be a full 40-character SHA' };
  if (input.branch !== fixBranchName(input.clusterId)) return { ok: false, step: 'input', detail: `the branch must be ${fixBranchName(input.clusterId)}, got ${input.branch}` };
  const epochId = input.epochId ?? 'e1';
  const receipt = await runSideEffects({
    journalDir: input.journalDir,
    taskId: `report:${fullName}:${input.clusterId}`,
    epochId,
    repo: fullName,
    clusterId: input.clusterId,
    idempotencyKeyFor: (stepId) => `winshift:report:${fullName}:${input.clusterId}:${epochId}:${stepId}`,
    steps: steps(input),
    ...(input.takeOver === true ? { takeOverStepIds: ['fork', 'push', 'pull'] } : {}),
  });
  const failed = receipt.steps.find((step) => step.status === 'failed');
  if (failed !== undefined) return { ok: false, step: failed.stepId, detail: failed.error ?? 'the step failed' };
  const fork = receipt.steps.find((step) => step.stepId === 'fork')?.result;
  const pull = receipt.steps.find((step) => step.stepId === 'pull')?.result;
  if (!isObject(fork) || !isObject(pull) || typeof fork.fullName !== 'string' || typeof pull.url !== 'string' || typeof pull.number !== 'number') return { ok: false, step: 'journal', detail: 'the journal holds no usable pull request result' };
  const updateError = typeof pull.updateError === 'string' ? { updateError: pull.updateError } : {};
  return { ok: true, url: pull.url, number: pull.number, fork: fork.fullName, created: pull.created === true, updated: pull.updated === true, ...updateError };
}
