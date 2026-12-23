/**
 * One cluster: Fixer then Inspector (`repairCluster`), and a quota refusal handled here. On `quota-exhausted` the night
 * writes `quota.sleep` with the reset time, sleeps until the reset plus 2 minutes in slices of at most 60 s (watching
 * the stop time) and runs the cluster again in a new Fixer epoch. A reset after the stop time defers the cluster.
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { errorCode, writeJsonAtomic } from '../durable/atomic-file.ts';
import type { Cluster } from '../diagnose/cluster.ts';
import { RETRY_WAITS_MS } from '../fix/backoff.ts';
import { runFixer } from '../fix/fixer.ts';
import type { FixerInput } from '../fix/fixer.ts';
import type { CommandOptions } from '../intake/command.ts';
import type { IntakeResult } from '../intake/run.ts';
import { inspect } from '../inspect/inspector.ts';
import type { LinuxWitness } from '../inspect/inspector.ts';
import type { SonarInspect } from '../inspect/sonar-check.ts';
import { repairCluster } from '../inspect/loop.ts';
import type { RepairResult } from '../inspect/loop.ts';
import type { RunLog } from '../log/events.ts';
import { RESET_MARGIN_MS, resetTime, sleepUntil } from './quota.ts';
import type { SleepClock } from './quota.ts';

export interface RepairContext {
  repo: string;
  repoDir: string;
  sha: string;
  worktreesDir: string;
  journalDir: string;
  /** Evidence of the Inspector goes under `<runDir>/inspect/<cluster-id>/`. */
  runDir: string;
  baseline: Extract<IntakeResult, { status: 'completed' }>;
  options: CommandOptions;
  witness: LinuxWitness;
  knownLinuxOnly: readonly string[];
  /** The patient's SonarQube project; the Inspector skips the `sonar` check without it. */
  sonar?: SonarInspect;
  env: NodeJS.ProcessEnv;
  timeoutSeconds: number;
  log: RunLog;
  clock: SleepClock;
  stopAt: number;
  prepare: (worktreeDir: string) => Promise<void>;
  /** Where the number of quota retries of a cluster is kept, so a restart picks the right Fixer epoch. */
  attemptFile: (clusterId: string) => string;
  phase: (name: string) => void;
}

export type ClusterOutcome = RepairResult | { status: 'deferred-quota'; clusterId: string; detail: string; costMicros: number };

export async function readAttempt(file: string): Promise<number> {
  try {
    const parsed = JSON.parse(await readFile(file, 'utf8')) as { attempt?: unknown };
    return typeof parsed.attempt === 'number' && Number.isSafeInteger(parsed.attempt) && parsed.attempt >= 0 ? parsed.attempt : 0;
  } catch (error) {
    if (errorCode(error) === 'ENOENT' || error instanceof SyntaxError) return 0;
    throw error;
  }
}

/** The Fixer's input for a cluster: it always carries the night's clock and stop time, never the real-clock default backoff. */
export function fixInput(ctx: RepairContext, cluster: Cluster, attempt: number): Omit<FixerInput, 'round'> {
  return {
    repo: ctx.repo,
    repoDir: ctx.repoDir,
    worktreeDir: join(ctx.worktreesDir, cluster.id),
    sha: ctx.sha,
    cluster,
    journalDir: ctx.journalDir,
    timeoutSeconds: ctx.timeoutSeconds,
    env: ctx.env,
    attempt,
    backoff: { clock: ctx.clock, stopAt: ctx.stopAt, waitsMs: RETRY_WAITS_MS },
    takeOver: true,
    prepare: ctx.prepare,
  };
}

function attemptOnce(ctx: RepairContext, cluster: Cluster, attempt: number): Promise<RepairResult> {
  const base = fixInput(ctx, cluster, attempt);
  const fix = (round: number, findings: readonly string[], resumeSession: string | undefined, previousHead: string | undefined) =>
    runFixer({ ...base, round, findings, ...(resumeSession === undefined ? {} : { resumeSession }), ...(previousHead === undefined ? {} : { previousHead }) });
  const check = (headSha: string) =>
    inspect({ cluster, sha: ctx.sha, headSha, worktreeDir: base.worktreeDir, runDir: join(ctx.runDir, 'inspect', cluster.id, headSha.slice(0, 7)), baseline: ctx.baseline, options: ctx.options, witness: ctx.witness, knownLinuxOnly: ctx.knownLinuxOnly, ...(ctx.sonar === undefined ? {} : { sonar: ctx.sonar }) });
  return repairCluster(cluster.id, fix, check, ctx.log);
}

/** Repair one cluster, sleeping through quota refusals while the stop time allows. Never throws for a Tirion problem. */
export async function repairWithQuota(ctx: RepairContext, cluster: Cluster): Promise<ClusterOutcome> {
  const file = ctx.attemptFile(cluster.id);
  let attempt = await readAttempt(file);
  let costMicros = 0;
  for (;;) {
    ctx.phase(`cluster ${cluster.id}`);
    const result = await attemptOnce(ctx, cluster, attempt);
    costMicros += result.costMicros;
    if (result.status !== 'quota-exhausted' || result.quota === undefined) return { ...result, costMicros };
    const reset = resetTime(result.quota, ctx.clock.now());
    const wakeAt = reset === undefined ? undefined : reset + RESET_MARGIN_MS;
    const deferred = wakeAt === undefined || wakeAt > ctx.stopAt;
    ctx.log.event('quota.sleep', { clusterId: cluster.id, line: result.quota.line, ...(reset === undefined ? {} : { resetsAt: new Date(reset).toISOString() }), ...(wakeAt === undefined ? {} : { sleepUntil: new Date(wakeAt).toISOString() }), deferred });
    if (deferred || wakeAt === undefined) return { status: 'deferred-quota', clusterId: cluster.id, detail: `quota exhausted (${result.quota.line}); the reset is after the stop time`, costMicros };
    ctx.phase(`quota sleep until ${new Date(wakeAt).toISOString()}`);
    if (!(await sleepUntil(wakeAt, ctx.stopAt, ctx.clock))) return { status: 'deferred-quota', clusterId: cluster.id, detail: 'the stop time came during the quota sleep', costMicros };
    attempt += 1;
    await writeJsonAtomic(file, { attempt });
  }
}
