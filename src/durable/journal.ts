import { join } from 'node:path';
import {
  FileOmegaDurableTaskJournalStore,
  omegaDurableTaskEpochReceiptToJson,
  planOmegaDurableTaskRecovery,
  replayOmegaDurableTaskEpoch,
  runOmegaDurableTaskEpoch,
} from '@future-agi/omega-core';
import type {
  JsonObject,
  JsonValue,
  OmegaDurableTaskEpochReceipt,
  OmegaDurableTaskStepHandler,
} from '@future-agi/omega-core';

const REPO = /^[A-Za-z0-9._@/-]+$/;
const PART = /^[A-Za-z0-9._-]+$/;

/** One side effect (a push, a workflow dispatch, a PR create, a Tirion run). It is journaled as an Omega `activity`. */
export interface SideEffectStep {
  stepId: string;
  input?: JsonValue;
  handler: OmegaDurableTaskStepHandler;
  metadata?: JsonObject;
}

export interface RunSideEffectsInput {
  journalDir: string;
  taskId: string;
  epochId: string;
  /** Repository the cluster belongs to, for example `owner/name`. */
  repo: string;
  clusterId: string;
  steps: readonly SideEffectStep[];
  /** Ids of steps whose live claim to take over, once the process that held it is known to be gone. */
  takeOverStepIds?: readonly string[];
  /** Overrides the default `winshift:<repo>:<clusterId>:<stepId>` key, for side effects not tied to a cluster (the Witness). */
  idempotencyKeyFor?: (stepId: string) => string;
}

export interface PlanRecoveryInput {
  journalDir: string;
  taskId: string;
  epochId: string;
  /** Step ids the epoch should hold; steps not journaled yet read as pending. */
  expectedStepIds?: readonly string[];
  /** Idle time after which a started step counts as stale. Omega's default is 5 minutes. */
  staleAfterMs?: number;
}

/** The journal of side-effect epochs. */
export function sideEffectJournalPath(journalDir: string): string {
  return join(journalDir, 'side-effects.json');
}

/** The journal of workflow tool-node calls (see `shift-runner.ts`). */
export function toolJournalPath(journalDir: string): string {
  return join(journalDir, 'tool-journal.json');
}

function assertMatches(name: string, value: string, pattern: RegExp): void {
  if (typeof value !== 'string' || !pattern.test(value)) {
    throw new Error(`invalid ${name} ${JSON.stringify(value)}: use letters, digits and . _ - only (repo may also hold / and @)`);
  }
}

function assertNonEmpty(name: string, value: string): void {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`${name} must be a non-empty string`);
  }
}

/** `winshift:<repo>:<clusterId>:<stepId>`: what an outside system can match to drop a repeated request. */
export function sideEffectKey(repo: string, clusterId: string, stepId: string): string {
  assertMatches('repo', repo, REPO);
  assertMatches('clusterId', clusterId, PART);
  assertMatches('stepId', stepId, PART);
  return `winshift:${repo}:${clusterId}:${stepId}`;
}

function validateJournalInput(input: { journalDir: string; taskId: string; epochId: string }): void {
  assertNonEmpty('journalDir', input.journalDir);
  assertNonEmpty('taskId', input.taskId);
  assertNonEmpty('epochId', input.epochId);
}

/**
 * Run side effects as one journaled epoch. A step that succeeded is replayed from the journal on a re-run, never
 * executed again. A step left `started` by a dead process is not run blindly: see `planRecovery`.
 */
export async function runSideEffects(input: RunSideEffectsInput): Promise<OmegaDurableTaskEpochReceipt> {
  validateJournalInput(input);
  if (input.steps.length === 0) {
    throw new Error('runSideEffects needs at least one step');
  }
  const seen = new Set<string>();
  const steps = input.steps.map((step) => {
    if (seen.has(step.stepId)) {
      throw new Error(`duplicate side-effect step id ${JSON.stringify(step.stepId)}`);
    }
    seen.add(step.stepId);
    return {
      stepId: step.stepId,
      stepKind: 'activity' as const,
      idempotencyKey: input.idempotencyKeyFor === undefined ? sideEffectKey(input.repo, input.clusterId, step.stepId) : input.idempotencyKeyFor(step.stepId),
      handler: step.handler,
      ...(step.input === undefined ? {} : { input: step.input }),
      ...(step.metadata === undefined ? {} : { metadata: step.metadata }),
    };
  });
  return runOmegaDurableTaskEpoch({
    taskId: input.taskId,
    epochId: input.epochId,
    steps,
    journal: new FileOmegaDurableTaskJournalStore(sideEffectJournalPath(input.journalDir)),
    ...(input.takeOverStepIds === undefined ? {} : { takeOverStepIds: [...input.takeOverStepIds] }),
  });
}

/**
 * Read an epoch's journal after a crash and decide what to do next (`resume`, `needs_review`, `restart`,
 * `needs_compensation`, `terminal`). Returns the recovery plan as JSON with the replayed `receipt` attached.
 */
export async function planRecovery(input: PlanRecoveryInput): Promise<JsonObject> {
  validateJournalInput(input);
  const journal = new FileOmegaDurableTaskJournalStore(sideEffectJournalPath(input.journalDir));
  const base = {
    journal,
    taskId: input.taskId,
    epochId: input.epochId,
    ...(input.expectedStepIds === undefined ? {} : { expectedStepIds: [...input.expectedStepIds] }),
  };
  const receipt = await replayOmegaDurableTaskEpoch(base);
  const plan = await planOmegaDurableTaskRecovery({
    ...base,
    ...(input.staleAfterMs === undefined ? {} : { staleAfterMs: input.staleAfterMs }),
  });
  const json = JSON.parse(JSON.stringify(plan)) as JsonObject;
  return { ...json, receipt: omegaDurableTaskEpochReceiptToJson(receipt) };
}
