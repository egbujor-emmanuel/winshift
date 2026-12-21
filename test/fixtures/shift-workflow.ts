import { appendFileSync } from 'node:fs';
import { defineWorkflow, inputStep, outputStep, tool, toolStep } from '@future-agi/omega-core';
import type { AgentWorkflow, ToolDefinition } from '@future-agi/omega-core';

export const STEP_NAMES = ['reproduce', 'diagnose', 'fix', 'verify'] as const;

export interface FixtureOptions {
  /** Append `{ step, pid }` lines here, one per tool call. */
  effectsFile: string;
  /** The tool that writes its effect and then never returns. */
  hangIn?: string | undefined;
  /** The tool that writes its effect and then throws, so a run can fail in-process. */
  failIn?: string | undefined;
  /** Whether `fix` declares itself idempotent, so Omega may run it again after a crash. Default true. */
  fixIdempotent?: boolean;
}

function neverReturns(): Promise<never> {
  return new Promise<never>(() => {
    setInterval(() => {}, 1_000);
  });
}

function stepTool(name: (typeof STEP_NAMES)[number], options: FixtureOptions): ToolDefinition {
  const idempotent = name !== 'fix' || options.fixIdempotent !== false;
  return tool({
    name,
    description: `Test step ${name}: appends one line to effects.jsonl.`,
    inputSchema: { clusterId: 'string' },
    annotations: { idempotent },
    execute: async ({ clusterId }: { clusterId: string }) => {
      appendFileSync(options.effectsFile, `${JSON.stringify({ step: name, pid: process.pid })}\n`);
      if (options.hangIn === name) {
        await neverReturns();
      }
      if (options.failIn === name) {
        throw new Error(`${name} failed on purpose`);
      }
      return { step: name, clusterId };
    },
  }) as ToolDefinition;
}

export function createFixtureTools(options: FixtureOptions): ToolDefinition[] {
  return STEP_NAMES.map((name) => stepTool(name, options));
}

/** input -> reproduce -> diagnose -> fix -> verify -> output */
export function createFixtureWorkflow(): AgentWorkflow {
  const args = { clusterId: '{{input.clusterId}}' };
  return defineWorkflow({
    id: 'winshift-kill-test',
    name: 'WinShift kill test',
    steps: [
      inputStep(),
      ...STEP_NAMES.map((name) => toolStep(name, name, { arguments: args })),
      outputStep('output', { inputFrom: 'nodes.verify.content' }),
    ],
  }).workflow;
}
