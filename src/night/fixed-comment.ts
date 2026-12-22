/**
 * A cluster whose tests pass upstream now: a comment on its draft pull request, on OUR fork only (`assertOwnFork`
 * refuses the upstream repository and a fork that is not the authenticated user's). It is journaled and the world is
 * looked at first (a comment with our marker is never posted twice), so a night killed here neither repeats nor loses it.
 */
import type { JsonValue } from '@future-agi/omega-core';
import { runSideEffects } from '../durable/journal.ts';
import { assertOwnFork, loginOf } from '../report/reporter.ts';
import { createGithubClient, tokenFromEnv } from '../witness/github.ts';
import type { GithubClient } from '../witness/github.ts';
import { parseRepoName } from '../witness/repo-name.ts';
import type { PatientCtx } from './patient-steps.ts';

/** `pr-<cluster>` in a store: the draft PR; `fork` is missing in records of older nights. */
export interface PrRecord {
  url: string;
  number: number;
  fork?: string;
}

const PULL_URL = /^https:\/\/github\.com\/([A-Za-z0-9-]+\/[A-Za-z0-9._-]+)\/pull\/\d+$/;

export function forkOfPr(pr: PrRecord): string | undefined {
  return pr.fork ?? PULL_URL.exec(pr.url)?.[1];
}

export function marker(clusterId: string, sha: string): string {
  return `<!-- winshift:fixed-upstream:${clusterId}:${sha} -->`;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The API client of the night, with its token from the environment. */
export function githubClientOf(ctx: PatientCtx): GithubClient {
  const { config } = ctx;
  return createGithubClient({ ...config.github.client, token: tokenFromEnv(config.env), ...(config.github.baseUrl === undefined ? {} : { baseUrl: config.github.baseUrl }) });
}

async function alreadyThere(client: GithubClient, path: string, mark: string): Promise<boolean> {
  const list = await client.json('GET', `${path}?per_page=100`);
  if (!list.ok) throw new Error(`listing comments: ${list.kind}: ${list.detail}`);
  return Array.isArray(list.value) && list.value.some((item) => isObject(item) && typeof item.body === 'string' && item.body.includes(mark));
}

function bodyOf(clusterId: string, sha: string): string {
  return `${marker(clusterId, sha)}\nThe tests of cluster \`${clusterId}\` pass on upstream \`${sha.slice(0, 7)}\` now: the problem this draft fixed has been fixed upstream. This pull request may not be needed any more.`;
}

/** What one journaled comment is made of: `kind` and `tag` make its journal ids, `mark` is the hidden marker in `body`. */
export interface CommentSpec {
  kind: string;
  epoch: string;
  tag: string;
  mark: string;
  body: string;
}

/** Comment once on the draft PR of `clusterId`, on our fork only. Returns whether a comment was posted by this call. */
export async function commentOnce(ctx: PatientCtx, clusterId: string, pr: PrRecord, spec: CommentSpec): Promise<boolean> {
  const fork = forkOfPr(pr);
  if (fork === undefined) throw new Error(`the pull request ${pr.url} is not on github.com: no comment`);
  const { config, patient } = ctx;
  const client = githubClientOf(ctx);
  const path = `/repos/${parseRepoName(fork).fullName}/issues/${pr.number}/comments`;
  const upstream = parseRepoName(patient.upstream).fullName;
  const receipt = await runSideEffects({
    journalDir: config.paths.journalDir,
    taskId: `${spec.kind}:${upstream}:${clusterId}`,
    epochId: spec.epoch,
    repo: upstream,
    clusterId,
    idempotencyKeyFor: (stepId) => `winshift:${spec.kind}:${upstream}:${clusterId}:${spec.tag}:${stepId}`,
    takeOverStepIds: ['comment'],
    steps: [
      {
        stepId: 'comment',
        handler: async () => {
          assertOwnFork(await loginOf(client), fork, patient.upstream);
          if (await alreadyThere(client, path, spec.mark)) return { result: { posted: false } };
          const made = await client.json('POST', path, { body: spec.body });
          if (!made.ok) throw new Error(`posting the comment: ${made.kind}: ${made.detail}`);
          return { result: { posted: true } as JsonValue };
        },
      },
    ],
  });
  const failed = receipt.steps.find((step) => step.status === 'failed');
  if (failed !== undefined) throw new Error(`the comment on ${pr.url} failed: ${failed.error ?? 'the step failed'}`);
  const result = receipt.steps.find((step) => step.stepId === 'comment')?.result;
  return isObject(result) && result.posted === true;
}

/** Comment once on the draft PR of `clusterId` that upstream `sha` fixed its problem. */
export function commentFixedUpstream(ctx: PatientCtx, clusterId: string, pr: PrRecord, sha: string): Promise<boolean> {
  const tag = sha.slice(0, 12);
  return commentOnce(ctx, clusterId, pr, { kind: 'comment', epoch: `fixed-${tag}`, tag, mark: marker(clusterId, sha), body: bodyOf(clusterId, sha) });
}
