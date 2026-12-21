import { appendFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { AgentWorkflowCheckpoint, AgentWorkflowStreamEvent } from '@future-agi/omega-core';
import { errorCode, writeJsonAtomic } from './atomic-file.ts';
import type { AtomicWriteOptions } from './atomic-file.ts';

const RUN_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const PHASES: ReadonlySet<unknown> = new Set(['after_superstep', 'waiting', 'failed', 'finished']);

export interface SavedCheckpoint {
  workflowRunId: string;
  savedAt: string;
  checkpoint: AgentWorkflowCheckpoint;
}

export interface CheckpointSaverOptions extends AtomicWriteOptions {
  /**
   * Save under this id instead of the event's own `workflowRunId`. Omega gives each run and each resume a
   * fresh run id, so WinShift names the run itself to keep one directory per cluster.
   */
  workflowRunId?: string;
}

export function assertRunId(workflowRunId: string): void {
  if (!RUN_ID.test(workflowRunId) || workflowRunId.includes('..')) {
    throw new Error(
      `invalid workflow run id ${JSON.stringify(workflowRunId)}: use letters, digits, '.', '_' and '-', starting with a letter or digit`,
    );
  }
}

/** The directory that holds one run's checkpoint files. */
export function runStateDir(stateDir: string, workflowRunId: string): string {
  assertRunId(workflowRunId);
  return join(stateDir, workflowRunId);
}

export function checkpointPath(stateDir: string, workflowRunId: string): string {
  return join(runStateDir(stateDir, workflowRunId), 'checkpoint.json');
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

function parseSaved(text: string, file: string): AgentWorkflowCheckpoint {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error(`checkpoint file ${file} is not valid JSON: ${(error as Error).message}`);
  }
  const checkpoint = (parsed as { checkpoint?: Record<string, unknown> } | null)?.checkpoint;
  const valid =
    typeof checkpoint === 'object' &&
    checkpoint !== null &&
    typeof checkpoint.id === 'string' &&
    PHASES.has(checkpoint.phase) &&
    typeof checkpoint.superstep === 'number' &&
    isStringArray(checkpoint.completedNodeIds) &&
    isStringArray(checkpoint.nextNodeIds) &&
    typeof checkpoint.state === 'object' &&
    checkpoint.state !== null;
  if (!valid) {
    throw new Error(`checkpoint file ${file} does not hold a workflow checkpoint`);
  }
  return checkpoint as unknown as AgentWorkflowCheckpoint;
}

/** The last complete checkpoint of a run, or `undefined` when none was saved. A stale `.tmp` file is ignored. */
export async function readCheckpoint(
  stateDir: string,
  workflowRunId: string,
): Promise<AgentWorkflowCheckpoint | undefined> {
  const file = checkpointPath(stateDir, workflowRunId);
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (error) {
    if (errorCode(error) === 'ENOENT') {
      return undefined;
    }
    throw error;
  }
  return parseSaved(text, file);
}

/**
 * An Omega `onEvent` handler that saves every `workflow.checkpointed` event to
 * `<stateDir>/<workflowRunId>/checkpoint.json` (atomically) and appends a line to `checkpoints.jsonl`.
 * Omega awaits the handler, so the checkpoint is on disk before the next step starts.
 */
export function createCheckpointSaver(
  stateDir: string,
  options: CheckpointSaverOptions = {},
): (event: AgentWorkflowStreamEvent) => Promise<void> {
  return async (event) => {
    if (event.kind !== 'workflow.checkpointed' || event.checkpoint === undefined) {
      return;
    }
    const workflowRunId = options.workflowRunId ?? event.workflowRunId;
    const dir = runStateDir(stateDir, workflowRunId);
    const savedAt = new Date().toISOString();
    const saved: SavedCheckpoint = { workflowRunId, savedAt, checkpoint: event.checkpoint };
    await writeJsonAtomic(join(dir, 'checkpoint.json'), saved, options);
    const { checkpoint } = event;
    const history = {
      ts: savedAt,
      id: checkpoint.id,
      phase: checkpoint.phase,
      superstep: checkpoint.superstep,
      completedNodeIds: checkpoint.completedNodeIds,
      nextNodeIds: checkpoint.nextNodeIds,
    };
    await appendFile(join(dir, 'checkpoints.jsonl'), `${JSON.stringify(history)}\n`);
  };
}
