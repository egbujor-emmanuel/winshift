import { mkdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  AgentWorkflowRunner,
  FileOmegaDurableTaskJournalStore,
  OmegaRuntime,
  ProviderRegistry,
  ToolRegistry,
  requireToolJournal,
  toolJournalSource,
} from '@future-agi/omega-core';
import type {
  AgentWorkflow,
  AgentWorkflowCheckpoint,
  AgentWorkflowRunOutput,
  AgentWorkflowStreamEvent,
  JsonValue,
  ToolDefinition,
} from '@future-agi/omega-core';
import { errorCode, writeJsonAtomic } from './atomic-file.ts';
import { createCheckpointSaver, readCheckpoint, runStateDir } from './checkpoints.ts';
import { toolJournalPath } from './journal.ts';
import type { RunLog } from '../log/events.ts';

export interface ShiftRunnerOptions {
  stateDir: string;
  journalDir: string;
  tools: readonly ToolDefinition[];
  log: RunLog;
}

export type ShiftOutcome =
  | { kind: 'ran'; run: AgentWorkflowRunOutput }
  | { kind: 'already_finished'; checkpoint: AgentWorkflowCheckpoint };

export interface ShiftRunner {
  /** Start a workflow under `workflowRunId`. Refuses an id that already has a checkpoint: resume it instead. */
  start(workflow: AgentWorkflow, input: JsonValue, workflowRunId: string): Promise<ShiftOutcome>;
  /** Continue a run from its last complete checkpoint, in this or any later process. */
  resume(workflowRunId: string): Promise<ShiftOutcome>;
}

interface RunRecord {
  workflowRunId: string;
  workflow: AgentWorkflow;
  input: JsonValue;
}

const RUN_FILE = 'run.json';

/** Throws unless the runner will journal its tool calls: a tool re-run after a crash must never be silent. */
export function assertDurableJournal(runner: AgentWorkflowRunner): void {
  const source = toolJournalSource(runner);
  if (source === 'none') {
    throw new Error('refusing to run a workflow without a durable tool journal (journal source: none)');
  }
}

function eventData(event: AgentWorkflowStreamEvent): Record<string, unknown> {
  const data: Record<string, unknown> = {
    workflowId: event.workflowId,
    workflowRunId: event.workflowRunId,
    superstep: event.superstep,
    nodeId: event.nodeId,
    nodeKind: event.nodeKind,
    attempt: event.attempt,
    error: event.error,
  };
  if (event.checkpoint !== undefined) {
    data.phase = event.checkpoint.phase;
    data.completedStepIds = event.checkpoint.completedNodeIds;
    data.nextStepIds = event.checkpoint.nextNodeIds;
  }
  return Object.fromEntries(Object.entries(data).filter(([, value]) => value !== undefined));
}

function isWorkflow(value: unknown): value is AgentWorkflow {
  const candidate = value as Partial<AgentWorkflow> | null;
  return (
    typeof candidate === 'object' &&
    candidate !== null &&
    typeof candidate.id === 'string' &&
    Array.isArray(candidate.nodes) &&
    Array.isArray(candidate.edges)
  );
}

async function readRunRecord(dir: string): Promise<RunRecord> {
  const file = join(dir, RUN_FILE);
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(file, 'utf8'));
  } catch (error) {
    const reason = errorCode(error) === 'ENOENT' ? 'is missing' : `cannot be read: ${(error as Error).message}`;
    throw new Error(`run record ${file} ${reason}`);
  }
  const record = parsed as Partial<RunRecord> | null;
  if (typeof record !== 'object' || record === null || !isWorkflow(record.workflow) || !('input' in record)) {
    throw new Error(`run record ${file} does not hold a workflow and its input`);
  }
  return record as RunRecord;
}

function buildRunner(options: ShiftRunnerOptions, workflowRunId: string): AgentWorkflowRunner {
  const registry = new ToolRegistry();
  for (const definition of options.tools) {
    registry.register(definition);
  }
  const runtime = new OmegaRuntime({ tools: registry, providers: new ProviderRegistry() });
  const saveCheckpoint = createCheckpointSaver(options.stateDir, { workflowRunId });
  const runner = new AgentWorkflowRunner({
    runtime,
    journal: {
      store: new FileOmegaDurableTaskJournalStore(toolJournalPath(options.journalDir)),
      runId: workflowRunId,
    },
    // Awaited by Omega: the checkpoint is on disk, and logged, before the next step starts.
    onEvent: async (event) => {
      await saveCheckpoint(event);
      options.log.event(event.kind, eventData(event));
    },
  });
  assertDurableJournal(runner);
  return runner;
}

function requireText(name: string, value: string): void {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`${name} must be a non-empty string`);
  }
}

export function createShiftRunner(options: ShiftRunnerOptions): ShiftRunner {
  requireText('stateDir', options.stateDir);
  requireText('journalDir', options.journalDir);
  mkdirSync(options.stateDir, { recursive: true });
  mkdirSync(options.journalDir, { recursive: true });
  requireToolJournal();
  const { log } = options;
  return {
    async start(workflow, input, workflowRunId) {
      const dir = runStateDir(options.stateDir, workflowRunId);
      if ((await readCheckpoint(options.stateDir, workflowRunId)) !== undefined) {
        throw new Error(`workflow run ${workflowRunId} already has a checkpoint: resume it instead of starting it again`);
      }
      const runner = buildRunner(options, workflowRunId);
      await writeJsonAtomic(join(dir, RUN_FILE), { workflowRunId, workflow, input } satisfies RunRecord);
      log.event('shift.start', { workflowRunId, workflowId: workflow.id });
      return { kind: 'ran', run: await runner.run(workflow, { input }) };
    },
    async resume(workflowRunId) {
      const dir = runStateDir(options.stateDir, workflowRunId);
      const checkpoint = await readCheckpoint(options.stateDir, workflowRunId);
      if (checkpoint === undefined) {
        throw new Error(`workflow run ${workflowRunId} has no checkpoint in ${dir}: nothing to resume`);
      }
      if (checkpoint.phase === 'finished') {
        log.event('resume.already_finished', { workflowRunId, superstep: checkpoint.superstep });
        return { kind: 'already_finished', checkpoint };
      }
      const record = await readRunRecord(dir);
      const runner = buildRunner(options, workflowRunId);
      log.event('resume.from_checkpoint', {
        workflowRunId,
        phase: checkpoint.phase,
        superstep: checkpoint.superstep,
        completedStepIds: checkpoint.completedNodeIds,
        nextStepIds: checkpoint.nextNodeIds,
      });
      const run = await runner.resume(record.workflow, { input: record.input }, { checkpoint });
      return { kind: 'ran', run };
    },
  };
}
