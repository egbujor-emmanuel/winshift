/**
 * The last step of a patient: the Reporter. For every accepted cluster it gathers the evidence the pull request body
 * needs from the stored results, opens the draft PR on our fork and logs `pr.opened`. A cluster that fails here is a
 * recorded `step.failed`; the others still get their pull request. `pr-<cluster-id>` in the patient's store marks a
 * finished cluster, so a step run again after a crash skips it.
 */
import { readFile } from 'node:fs/promises';
import type { Cluster } from '../diagnose/cluster.ts';
import type { RepairResult } from '../inspect/loop.ts';
import { testKey } from '../witness/compare.ts';
import { createGithubClient, tokenFromEnv } from '../witness/github.ts';
import { buildPrBody, prTitle } from '../report/pr-body.ts';
import type { PrCheck } from '../report/pr-body.ts';
import { openDraftPr } from '../report/reporter.ts';
import type { ReporterFork } from '../report/reporter.ts';
import { completedIntake } from './patient-steps.ts';
import type { PatientCtx, WitnessStepResult } from './patient-steps.ts';

export type Accepted = Pick<RepairResult, 'branch' | 'headSha' | 'sessionId' | 'inspections'> & { status: 'accepted' };

export interface ReportStepResult {
  opened: string[];
  failed: string[];
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The id of the Linux witness run, read from the `witness.json` the Inspector kept. */
async function linuxRunId(file: string | undefined): Promise<number | undefined> {
  if (file === undefined) return undefined;
  try {
    const parsed: unknown = JSON.parse(await readFile(file, 'utf8'));
    const id = typeof parsed === 'object' && parsed !== null ? (parsed as { runId?: unknown }).runId : undefined;
    return typeof id === 'number' && Number.isSafeInteger(id) ? id : undefined;
  } catch {
    return undefined;
  }
}

export async function composeFor(ctx: PatientCtx, cluster: Cluster, outcome: Accepted, fork: ReporterFork): Promise<{ title: string; body: string }> {
  const last = outcome.inspections.at(-1);
  const windows = await completedIntake(ctx);
  const suite = typeof windows === 'string' ? 'the Windows suite totals are unknown' : `the Windows suite had ${windows.totals.total} tests, ${windows.totals.failed} failing`;
  const sonarUrl = typeof last?.sonar === 'object' ? last.sonar.url : undefined;
  const checks: PrCheck[] = (last?.checks ?? []).map((check) => ({ name: check.name, status: check.status, detail: check.detail, ...(check.name === 'sonar' && sonarUrl !== undefined ? { url: sonarUrl } : {}) }));
  const after = checks.filter((check) => check.name === 'cluster-tests' || check.name === 'full-suite').map((check) => `${check.name}: ${check.detail}`);
  const runId = await linuxRunId(last?.checks.find((check) => check.name === 'linux-witness')?.evidence[0]);
  const info = {
    upstream: ctx.patient.upstream,
    clusterId: cluster.id,
    cls: cluster.cls,
    evidence: cluster.evidence.split('\n', 1)[0] ?? '',
    tests: cluster.failures.map((failure) => `${failure.file} :: ${failure.title}`),
    windowsBefore: `${cluster.failures.length} cluster tests failing; ${suite}`,
    windowsAfter: after.join('; ') || 'no Windows check result is stored',
    checks,
    ...(outcome.sessionId === undefined ? {} : { sessionId: outcome.sessionId }),
    ...(runId === undefined ? {} : { linuxRunUrl: `https://github.com/${fork.fullName}/actions/runs/${runId}` }),
  };
  return { title: prTitle(info), body: buildPrBody(info) };
}

async function reportCluster(ctx: PatientCtx, cluster: Cluster, outcome: Accepted): Promise<void> {
  const { config, patient } = ctx;
  const { branch, headSha } = outcome;
  if (branch === undefined || headSha === undefined) throw new Error('the accepted result names no branch or head');
  const { github } = config;
  const token = tokenFromEnv(config.env);
  const result = await openDraftPr({
    client: createGithubClient({ ...github.client, token, ...(github.baseUrl === undefined ? {} : { baseUrl: github.baseUrl }) }),
    upstream: patient.upstream,
    repoDir: ctx.repoDir,
    journalDir: config.paths.journalDir,
    clusterId: cluster.id,
    branch,
    headSha,
    compose: (fork) => composeFor(ctx, cluster, outcome, fork),
    epochId: `night-${config.paths.date}`,
    token,
    takeOver: true,
    ...(github.pushUrl === undefined ? {} : { pushUrl: github.pushUrl }),
    ...(github.fork === undefined ? {} : { fork: github.fork }),
  });
  if (!result.ok) throw new Error(`the Reporter failed at ${result.step}: ${result.detail}`);
  config.log.event('pr.opened', { repo: patient.upstream, clusterId: cluster.id, url: result.url, number: result.number, fork: result.fork, branch, draft: true, created: result.created, updated: result.updated, ...(result.updateError === undefined ? {} : { updateError: result.updateError }) });
  await ctx.store.write(`pr-${cluster.id}`, { url: result.url, number: result.number, fork: result.fork });
}

/** Open a draft PR for every accepted cluster of the patient. Never throws for one cluster's problem. */
export async function reportStepBody(ctx: PatientCtx): Promise<ReportStepResult> {
  const result: ReportStepResult = { opened: [], failed: [] };
  const found = await ctx.store.read<{ clusters?: Cluster[] }>('clusters');
  const witness = await ctx.store.read<WitnessStepResult | { skipped: string }>('witness');
  if (found?.clusters === undefined || witness === undefined || 'skipped' in witness) return result;
  const wanted = new Set(witness.windowsOnly);
  for (const whole of found.clusters) {
    const outcome = await ctx.store.read<Accepted>(`cluster-${whole.id}`);
    if (outcome?.status !== 'accepted' || (await ctx.store.read(`pr-${whole.id}`)) !== undefined) continue;
    const cluster = { ...whole, failures: whole.failures.filter((failure) => wanted.has(testKey(failure))) };
    try {
      await reportCluster(ctx, cluster, outcome);
      result.opened.push(cluster.id);
    } catch (error) {
      ctx.config.log.event('step.failed', { repo: ctx.patient.upstream, step: 'reporter', clusterId: cluster.id, error: message(error) });
      result.failed.push(cluster.id);
    }
  }
  return result;
}
