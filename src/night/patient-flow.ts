/**
 * One patient as an Omega workflow on the existing shift runner: input -> prepare -> intake -> flaky -> clusters ->
 * witness -> repair -> report -> output. Every step is a checkpointed tool node. A step stores its result in the
 * patient's state directory before it returns, so a step run again after a crash finds it and does nothing; the side
 * effects inside (Tirion, fork, push) are journaled with idempotency keys by the Fixer and the Witness.
 * A step that throws is a recorded `step.failed`; the patient's later steps are skipped and the night moves on.
 */
import { join } from 'node:path';
import { defineWorkflow, inputStep, outputStep, tool, toolStep } from '@future-agi/omega-core';
import type { AgentWorkflow, ToolDefinition } from '@future-agi/omega-core';
import { readCheckpoint } from '../durable/checkpoints.ts';
import { createShiftRunner } from '../durable/shift-runner.ts';
import type { Cluster } from '../diagnose/cluster.ts';
import { testKey } from '../witness/compare.ts';
import type { Prepared } from './install.ts';
import { patientDir, patientRunId, patientSlug, patientStateDir } from './paths.ts';
import type { Patient } from './patients.ts';
import { clustersStep, completedIntake, flakyStep, intakeOptions, intakeStep, linuxWitnessFor, prepareStep, witnessStep } from './patient-steps.ts';
import type { Completed, NightConfig, PatientCtx, WitnessStepResult } from './patient-steps.ts';
import type { RepairResult } from '../inspect/loop.ts';
import type { SonarInspect } from '../inspect/sonar-check.ts';
import { createSonarClient } from '../sonar/client.ts';
import { repairWithQuota } from './repair.ts';
import { reportStepBody } from './report-step.ts';
import type { RepairContext } from './repair.ts';
import { lowDiskReason } from './disk-guard.ts';
import { createStore } from './store.ts';
import { linkNodeModules } from './worktree-deps.ts';

export const STEPS = ['prepare', 'intake', 'flaky', 'clusters', 'witness', 'repair', 'report'] as const;
type StepName = (typeof STEPS)[number];

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function checksOf(outcome: object): string[] {
  const last = 'inspections' in outcome ? (outcome as RepairResult).inspections.at(-1) : undefined;
  return last === undefined ? [] : last.checks.map((check) => `${check.name}:${check.status}`);
}

/** The SonarQube gate of the last inspection, with the detail of the check, for the morning report. */
function sonarOf(outcome: object): { sonar?: { status: string; url?: string; detail?: string } } {
  const last = 'inspections' in outcome ? (outcome as RepairResult).inspections.at(-1) : undefined;
  if (typeof last?.sonar !== 'object') return {};
  const detail = last.checks.find((check) => check.name === 'sonar')?.detail;
  return { sonar: { ...last.sonar, ...(detail === undefined ? {} : { detail }) } };
}

export interface Recorded {
  status: string;
  detail: string;
  rounds?: number;
  branch?: string;
  headSha?: string;
  sessionId?: string;
  rateLimitRetries?: number;
  cutOffSessions?: string[];
  costMicros?: number;
}

export function recordCluster(ctx: PatientCtx, cluster: Cluster, outcome: Recorded): void {
  const full = outcome;
  ctx.config.log.event('cluster.result', {
    repo: ctx.patient.upstream,
    clusterId: cluster.id,
    cls: cluster.cls,
    evidence: cluster.evidence.split('\n', 1)[0]?.slice(0, 200) ?? '',
    tests: cluster.failures.slice(0, 20).map((failure) => `${failure.file} :: ${failure.title}`),
    status: full.status,
    detail: full.detail,
    ...(full.rounds === undefined ? {} : { rounds: full.rounds }),
    ...(full.branch === undefined ? {} : { branch: full.branch }),
    ...(full.headSha === undefined ? {} : { headSha: full.headSha }),
    ...(full.sessionId === undefined ? {} : { sessionId: full.sessionId }),
    ...(full.rateLimitRetries === undefined ? {} : { rateLimitRetries: full.rateLimitRetries }),
    ...(full.cutOffSessions === undefined ? {} : { cutOffSessions: full.cutOffSessions }),
    costMicros: full.costMicros ?? 0,
    checks: checksOf(outcome),
    ...sonarOf(outcome),
  });
}

/** The patient's SonarQube project and a client on the night's clock, or `undefined` when it has no project. */
function sonarInspect(ctx: PatientCtx): SonarInspect | undefined {
  const { config, patient } = ctx;
  if (patient.sonar === undefined) return undefined;
  const client = createSonarClient({ ...config.sonar?.client, now: config.clock.now, sleep: config.clock.sleep });
  return { repo: patient.upstream, project: patient.sonar, client, stopAt: config.stopAt, log: config.log, ...(config.sonar?.deadlineMs === undefined ? {} : { deadlineMs: config.sonar.deadlineMs }), ...(config.sonar?.intervalMs === undefined ? {} : { intervalMs: config.sonar.intervalMs }) };
}

export function repairContext(ctx: PatientCtx, prepared: Prepared, windows: Completed, witness: WitnessStepResult): RepairContext {
  const { config } = ctx;
  const sonar = sonarInspect(ctx);
  return {
    repo: ctx.patient.upstream,
    repoDir: ctx.repoDir,
    sha: prepared.sha,
    worktreesDir: join(config.paths.worktreesDir, patientSlug(ctx.patient.upstream)),
    journalDir: config.paths.journalDir,
    runDir: ctx.evidenceDir,
    baseline: windows,
    options: intakeOptions(ctx),
    witness: linuxWitnessFor(ctx, prepared),
    knownLinuxOnly: witness.linuxOnly,
    ...(sonar === undefined ? {} : { sonar }),
    env: config.env,
    timeoutSeconds: config.tirionTimeoutSeconds,
    log: config.log,
    clock: config.clock,
    stopAt: config.stopAt,
    prepare: async (worktreeDir) => {
      await linkNodeModules(ctx.repoDir, worktreeDir);
      if (ctx.patient.packageDir !== undefined) await linkNodeModules(ctx.repoDir, worktreeDir, ctx.patient.packageDir);
    },
    attemptFile: (clusterId) => ctx.store.file(`attempt-${clusterId}`),
    phase: config.phase,
  };
}

export async function oneCluster(ctx: PatientCtx, rctx: RepairContext, cluster: Cluster, deferred: boolean): Promise<Recorded> {
  if (deferred) return { status: 'deferred-quota', detail: 'an earlier cluster found the Tirion quota used up until after the stop time' };
  if (ctx.config.clock.now() >= ctx.config.stopAt) return { status: 'deferred-stop', detail: 'the stop time had passed before this cluster started' };
  try {
    const low = await lowDiskReason({ env: ctx.config.env, log: ctx.config.log }, ctx.config.paths.worktreesDir, { repo: ctx.patient.upstream, clusterId: cluster.id });
    if (low !== undefined) return { status: 'deferred-disk', detail: low };
    return await repairWithQuota(rctx, cluster);
  } catch (error) {
    ctx.config.log.event('step.failed', { repo: ctx.patient.upstream, step: 'cluster', clusterId: cluster.id, error: message(error) });
    return { status: 'failed', detail: message(error) };
  }
}

export async function repairStep(ctx: PatientCtx): Promise<{ clusters: string[] } | { skipped: string }> {
  const found = await ctx.store.read<{ clusters?: Cluster[] }>('clusters');
  const witness = await ctx.store.read<WitnessStepResult | { skipped: string }>('witness');
  const prepared = await ctx.store.read<Prepared>('prepare');
  const intake = await completedIntake(ctx);
  if (found?.clusters === undefined || witness === undefined || 'skipped' in witness || prepared === undefined || typeof intake === 'string') return { skipped: 'no cluster to repair' };
  const wanted = new Set(witness.windowsOnly);
  const rctx = repairContext(ctx, prepared, intake, witness);
  let deferred = false;
  const done: string[] = [];
  for (const whole of found.clusters) {
    const cluster = { ...whole, failures: whole.failures.filter((failure) => wanted.has(testKey(failure))) };
    const name = `cluster-${cluster.id}`;
    if ((await ctx.store.read(name)) !== undefined) continue;
    const outcome: Recorded = cluster.failures.length === 0 ? { status: 'not-windows-only', detail: 'every test of the cluster also fails on Linux' } : await oneCluster(ctx, rctx, cluster, deferred);
    deferred = deferred || outcome.status === 'deferred-quota';
    await ctx.store.write(name, outcome);
    recordCluster(ctx, cluster, outcome);
    done.push(cluster.id);
  }
  return { clusters: done };
}

async function reportStep(ctx: PatientCtx): Promise<{ repo: string; opened: string[]; failed: string[] }> {
  const reported = await reportStepBody(ctx);
  ctx.config.log.event('patient.done', { repo: ctx.patient.upstream, prsOpened: reported.opened.length, prsFailed: reported.failed.length });
  return { repo: ctx.patient.upstream, ...reported };
}

const BODIES: Record<StepName, (ctx: PatientCtx) => Promise<unknown>> = {
  prepare: prepareStep,
  intake: intakeStep,
  flaky: flakyStep,
  clusters: clustersStep,
  witness: witnessStep,
  repair: repairStep,
  report: reportStep,
};

/** Run one step under the rules above. Never throws. */
export async function runStep(ctx: PatientCtx, name: StepName): Promise<{ step: StepName; status: 'done' | 'skipped' | 'failed' }> {
  const { log } = ctx.config;
  ctx.config.phase(`${ctx.patient.upstream} ${name}`);
  try {
    if ((await ctx.store.read('failed')) !== undefined && name !== 'report') return { step: name, status: 'skipped' };
    if ((await ctx.store.read(name)) !== undefined) {
      log.event('step.replayed', { repo: ctx.patient.upstream, step: name });
      return { step: name, status: 'done' };
    }
    const value = await BODIES[name](ctx);
    await ctx.store.write(name, value ?? {});
    log.event('step.done', { repo: ctx.patient.upstream, step: name });
    return { step: name, status: 'done' };
  } catch (error) {
    log.event('step.failed', { repo: ctx.patient.upstream, step: name, error: message(error) });
    await ctx.store.write('failed', { step: name, error: message(error) }).catch(() => undefined);
    return { step: name, status: 'failed' };
  }
}

function stepTools(ctx: PatientCtx): ToolDefinition[] {
  return STEPS.map(
    (name) =>
      tool({
        name,
        description: `WinShift patient step ${name}.`,
        inputSchema: { repo: 'string' },
        annotations: { idempotent: true },
        execute: async () => runStep(ctx, name),
      }) as ToolDefinition,
  );
}

function patientWorkflow(): AgentWorkflow {
  const args = { repo: '{{input.repo}}' };
  return defineWorkflow({
    id: 'winshift-patient',
    name: 'WinShift patient',
    steps: [inputStep(), ...STEPS.map((name) => toolStep(name, name, { arguments: args })), outputStep('output', { inputFrom: 'nodes.report.content' })],
  }).workflow;
}

export type PatientOutcome = 'finished' | 'resumed' | 'already-finished' | 'failed';

/** The context of a patient on this night: its clone, its state directory and its evidence folder. */
export function patientCtx(config: NightConfig, patient: Patient): PatientCtx {
  const { paths } = config;
  return { config, patient, store: createStore(patientStateDir(paths, patient.upstream)), repoDir: patientDir(paths, patient.upstream), evidenceDir: join(paths.runDir, patientSlug(patient.upstream)) };
}

/** Start the patient's workflow, or continue it from its checkpoint. Never throws. */
export async function runPatient(config: NightConfig, patient: Patient): Promise<PatientOutcome> {
  const { log, paths } = config;
  const ctx = patientCtx(config, patient);
  const runId = patientRunId(paths.date, patient.upstream);
  try {
    const runner = createShiftRunner({ stateDir: paths.stateDir, journalDir: paths.journalDir, tools: stepTools(ctx), log });
    const before = await readCheckpoint(paths.stateDir, runId);
    if (before?.phase === 'finished') return 'already-finished';
    log.event('patient.start', { repo: patient.upstream, resumed: before !== undefined });
    const outcome = before === undefined ? await runner.start(patientWorkflow(), { repo: patient.upstream }, runId) : await runner.resume(runId);
    if (outcome.kind === 'ran' && outcome.run.status !== 'succeeded') {
      log.event('step.failed', { repo: patient.upstream, step: 'workflow', error: outcome.run.steps.find((step) => step.status === 'failed')?.error ?? outcome.run.status });
      return 'failed';
    }
    return before === undefined ? 'finished' : 'resumed';
  } catch (error) {
    log.event('step.failed', { repo: patient.upstream, step: 'workflow', error: message(error) });
    return 'failed';
  }
}
