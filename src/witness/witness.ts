/**
 * The Witness: prove that a failure seen on Windows passes on Linux. The three side effects (fork, enable Actions,
 * push the witness branch) are journaled through `runSideEffects`, each under `winshift:witness:<upstream>:<sha>:<step>`,
 * so a finished step is replayed on a re-run and never done twice. Waiting for the run and comparing read only.
 */
import type { JsonValue } from '@future-agi/omega-core';
import { runSideEffects } from '../durable/journal.ts';
import type { SideEffectStep } from '../durable/journal.ts';
import type { IntakeResult } from '../intake/run.ts';
import { pushWitnessBranch } from './branch.ts';
import { compareRuns } from './compare.ts';
import type { Comparison } from './compare.ts';
import { enableActions, findOrCreateFork } from './fork.ts';
import type { ForkOptions } from './fork.ts';
import type { GithubClient } from './github.ts';
import { isFullSha, parseRepoName } from './repo-name.ts';
import { awaitWitnessRun } from './runs.ts';
import type { AwaitOptions } from './runs.ts';

export interface WitnessInput {
  /** `owner/repo` of the patient project. */
  upstream: string;
  /** The patient commit the Windows run was made at. */
  sha: string;
  /** A local clone of the patient that holds `sha`. */
  repoDir: string;
  journalDir: string;
  client: GithubClient;
  /** The rendered workflow file (see `renderWorkflow`). */
  workflow: string;
  /** The Windows intake result to compare with. */
  windows: IntakeResult;
  token?: string;
  pushUrl?: string;
  fork?: ForkOptions;
  wait?: AwaitOptions;
  /** The caller holds the night lock: a step left `started` by a dead process may be run again. */
  takeOver?: boolean;
}

export type WitnessReport =
  | { status: 'compared'; branch: string; headSha: string; runId: number; conclusion: string; comparison: Comparison }
  | { status: 'failed'; step: string; detail: string };

/** The journal key of one witness step. */
export function witnessKey(upstream: string, sha: string, stepId: string): string {
  const { fullName } = parseRepoName(upstream);
  if (!isFullSha(sha)) throw new TypeError('sha must be a full 40-character lowercase commit SHA');
  if (!/^[A-Za-z0-9._-]+$/.test(stepId)) throw new TypeError(`invalid step id ${JSON.stringify(stepId)}`);
  return `winshift:witness:${fullName}:${sha}:${stepId}`;
}

function fail(detail: string): never {
  throw new Error(detail);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function stepResult(receipt: { steps: readonly { stepId: string; result?: JsonValue }[] }, stepId: string): Record<string, unknown> | undefined {
  const result = receipt.steps.find((step) => step.stepId === stepId)?.result;
  return isObject(result) ? result : undefined;
}

function forkNameOf(priorResults: Readonly<Record<string, JsonValue>>): string {
  const fork = priorResults.fork;
  const name = isObject(fork) ? fork.fullName : undefined;
  return typeof name === 'string' ? name : fail('the fork step left no result');
}

function witnessSteps(input: WitnessInput, fullName: string): SideEffectStep[] {
  return [
    {
      stepId: 'fork',
      handler: async () => {
        const found = await findOrCreateFork(input.client, fullName, input.fork);
        return found.ok ? { result: { ...found.fork } } : fail(`${found.step}: ${found.detail}`);
      },
    },
    {
      stepId: 'actions',
      handler: async ({ priorResults }) => {
        const done = await enableActions(input.client, forkNameOf(priorResults));
        return done.ok ? { result: { changed: done.changed } } : fail(`${done.step}: ${done.detail}`);
      },
    },
    {
      stepId: 'push',
      handler: async ({ priorResults }) => {
        const options = { repoDir: input.repoDir, workflow: input.workflow, ...(input.token === undefined ? {} : { token: input.token }), ...(input.pushUrl === undefined ? {} : { pushUrl: input.pushUrl }) };
        const pushed = await pushWitnessBranch({ fullName: forkNameOf(priorResults) }, input.sha, options);
        return pushed.ok ? { result: { branch: pushed.branch, headSha: pushed.headSha, pushed: pushed.pushed } } : fail(pushed.detail);
      },
    },
  ];
}

export type Prepared = { ok: true; fork: string; branch: string; headSha: string } | { ok: false; step: string; detail: string };

/** Do the three side effects. Returns the fork and the pushed branch, or the first step that failed. */
export async function prepareWitness(input: WitnessInput): Promise<Prepared> {
  const { sha } = input;
  const { fullName } = parseRepoName(input.upstream);
  const receipt = await runSideEffects({
    journalDir: input.journalDir,
    taskId: `witness:${fullName}:${sha}`,
    epochId: 'e1',
    repo: fullName,
    clusterId: 'witness',
    idempotencyKeyFor: (stepId) => witnessKey(fullName, sha, stepId),
    steps: witnessSteps(input, fullName),
    ...(input.takeOver === true ? { takeOverStepIds: ['fork', 'actions', 'push'] } : {}),
  });
  const failedStep = receipt.steps.find((step) => step.status === 'failed');
  if (failedStep !== undefined) return { ok: false, step: failedStep.stepId, detail: failedStep.error ?? 'the step failed' };
  const fork = stepResult(receipt, 'fork');
  const push = stepResult(receipt, 'push');
  if (typeof fork?.fullName !== 'string' || typeof push?.branch !== 'string' || typeof push.headSha !== 'string') {
    return { ok: false, step: 'journal', detail: 'the journal holds no usable fork or push result' };
  }
  return { ok: true, fork: fork.fullName, branch: push.branch, headSha: push.headSha };
}

/** The whole Witness: fork, push, wait for the Linux run, compare with the Windows result. */
export async function runWitness(input: WitnessInput): Promise<WitnessReport> {
  if (!isFullSha(input.sha)) throw new TypeError('sha must be a full 40-character lowercase commit SHA');
  const prepared = await prepareWitness(input);
  if (!prepared.ok) return { status: 'failed', step: prepared.step, detail: prepared.detail };
  const waited = await awaitWitnessRun(input.client, prepared.fork, prepared.branch, prepared.headSha, input.wait);
  if (waited.status === 'timeout' || waited.status === 'error') return { status: 'failed', step: 'await', detail: waited.detail };
  const file = waited.status === 'completed' ? waited.file : { status: 'witness-error' as const, detail: waited.detail };
  const comparison = compareRuns(input.windows, file);
  return { status: 'compared', branch: prepared.branch, headSha: prepared.headSha, runId: waited.runId, conclusion: waited.conclusion, comparison };
}
