/** The first five steps of a patient: prepare, intake, flaky rerun, clusters, witness. Each returns what it found; the flow stores it. */
import { join } from 'node:path';
import { clusterFailures } from '../diagnose/cluster.ts';
import type { Cluster } from '../diagnose/cluster.ts';
import type { CommandOptions } from '../intake/command.ts';
import { runIntake } from '../intake/run.ts';
import type { IntakeResult } from '../intake/run.ts';
import type { FixTarget } from '../inspect/inspector.ts';
import type { RunLog } from '../log/events.ts';
import { createSonarClient } from '../sonar/client.ts';
import type { SonarClient, SonarClientOptions, SonarResult } from '../sonar/client.ts';
import { testKey } from '../witness/compare.ts';
import { confirmFailures } from '../witness/flaky.ts';
import type { FlakyReport } from '../witness/flaky.ts';
import { createGithubClient, tokenFromEnv } from '../witness/github.ts';
import type { GithubClientOptions } from '../witness/github.ts';
import type { ForkOptions } from '../witness/fork.ts';
import type { AwaitOptions } from '../witness/runs.ts';
import { renderWorkflow } from '../witness/workflow.ts';
import type { SonarJobInput } from '../witness/workflow.ts';
import { runWitness } from '../witness/witness.ts';
import type { WitnessReport } from '../witness/witness.ts';
import { excludeByproducts } from './byproducts.ts';
import { preparePatient } from './install.ts';
import type { Prepared } from './install.ts';
import { netOf } from './net-retry.ts';
import type { NightPaths } from './paths.ts';
import type { Patient } from './patients.ts';
import type { SleepClock } from './quota.ts';
import type { Store } from './store.ts';

export interface GithubConfig {
  baseUrl?: string;
  /** Tests push the witness branch to a local bare repository. */
  pushUrl?: string;
  /** The full commit SHA of our `winshift` repository that holds `witness-run`. */
  winshiftRef: string;
  fork?: ForkOptions;
  wait?: AwaitOptions;
  /** Overrides for the API client (sleep, fetch, retry limits); tests use it to skip rate-limit waits. */
  client?: Omit<GithubClientOptions, 'token' | 'baseUrl'>;
}

/** How the Inspector reaches SonarQube Cloud; every field is for tests. */
export interface SonarConfig {
  /** Options of the anonymous Web API client (`baseUrl`, `fetch`, retry waits); the night's clock is always used. */
  client?: Omit<SonarClientOptions, 'now' | 'sleep'>;
  /** How long to wait for the analysis of a fix head; 25 minutes by default. */
  deadlineMs?: number;
  intervalMs?: number;
}

export interface NightConfig {
  paths: NightPaths;
  stopAt: number;
  log: RunLog;
  env: NodeJS.ProcessEnv;
  clock: SleepClock;
  phase: (name: string) => void;
  cloneUrl: (upstream: string) => string;
  github: GithubConfig;
  intake: CommandOptions;
  tirionTimeoutSeconds: number;
  reruns?: number;
  sonar?: SonarConfig;
}

export interface PatientCtx {
  config: NightConfig;
  patient: Patient;
  store: Store;
  repoDir: string;
  /** Evidence of this patient: `runs/<date>/<repo>/`. */
  evidenceDir: string;
}

export type Completed = Extract<IntakeResult, { status: 'completed' }>;

export interface WitnessStepResult {
  report: WitnessReport;
  /** `testKey` of the failures that fail on Windows only; the clusters to repair are made of these. */
  windowsOnly: string[];
  linuxOnly: string[];
}

export async function prepareStep(ctx: PatientCtx): Promise<Prepared> {
  const { patient, config } = ctx;
  const prepared = await preparePatient({ upstream: patient.upstream, ...(patient.sha === undefined ? {} : { sha: patient.sha }), installScripts: patient.installScripts === true, resolvedDir: join(ctx.evidenceDir, 'install'), log: config.log, net: netOf(config), repoDir: ctx.repoDir, cloneUrl: config.cloneUrl(patient.upstream) });
  config.log.event('prepare.done', { repo: patient.upstream, sha: prepared.sha, packageManager: prepared.packageManager, installed: prepared.installed });
  return prepared;
}

/** The Intake options of this patient: the night's, plus its `packageDir` (every Intake, rerun and Inspector run uses it). */
export function intakeOptions(ctx: PatientCtx): CommandOptions {
  const { packageDir } = ctx.patient;
  return packageDir === undefined ? ctx.config.intake : { ...ctx.config.intake, packageDir };
}

export async function intakeStep(ctx: PatientCtx): Promise<IntakeResult> {
  const result = await runIntake(ctx.repoDir, join(ctx.evidenceDir, 'intake'), intakeOptions(ctx));
  await excludeByproducts(ctx.repoDir, ctx.config.log, ctx.patient.upstream);
  const totals = result.status === 'completed' ? result.totals : undefined;
  ctx.config.log.event('intake.done', { repo: ctx.patient.upstream, status: result.status, ...(totals ?? {}), ...('detail' in result ? { detail: result.detail } : {}) });
  return result;
}

/** The completed Intake of the patient, or why there is none. */
export async function completedIntake(ctx: PatientCtx): Promise<Completed | string> {
  const intake = await ctx.store.read<IntakeResult>('intake');
  if (intake === undefined) return 'no intake result';
  return intake.status === 'completed' ? intake : `the Intake ended as ${intake.status}`;
}

export async function flakyStep(ctx: PatientCtx): Promise<FlakyReport | { skipped: string }> {
  const intake = await completedIntake(ctx);
  if (typeof intake === 'string') return { skipped: intake };
  const report = await confirmFailures(ctx.repoDir, join(ctx.evidenceDir, 'flaky'), intake.failures, intakeOptions(ctx), ctx.config.reruns);
  ctx.config.log.event('flaky.done', { repo: ctx.patient.upstream, failures: intake.failures.length, deterministic: report.deterministic.length, flaky: report.flaky.length, flakyTests: report.flaky.slice(0, 50).map((item) => `${item.failure.file} :: ${item.failure.title} (${item.reason})`) });
  return report;
}

export async function clustersStep(ctx: PatientCtx): Promise<{ clusters: Cluster[] } | { skipped: string }> {
  const flaky = await ctx.store.read<FlakyReport | { skipped: string }>('flaky');
  if (flaky === undefined || 'skipped' in flaky) return { skipped: flaky === undefined ? 'no flaky report' : flaky.skipped };
  const clusters = clusterFailures(flaky.deterministic);
  ctx.config.log.event('clusters.found', { repo: ctx.patient.upstream, count: clusters.length, clusters: clusters.map((cluster) => `${cluster.id} ${cluster.cls} ${cluster.evidence.split('\n', 1)[0]?.slice(0, 120) ?? ''} (${cluster.failures.length} tests)`) });
  return { clusters };
}

const sonarClients = new WeakMap<PatientCtx, SonarClient>();
const mainBranches = new WeakMap<PatientCtx, Promise<SonarResult<string>>>();

/** The patient's anonymous SonarQube client, on the night's clock; one per patient. */
export function sonarClientFor(ctx: PatientCtx): SonarClient {
  const { config } = ctx;
  let client = sonarClients.get(ctx);
  if (client === undefined) {
    client = createSonarClient({ ...config.sonar?.client, now: config.clock.now, sleep: config.clock.sleep });
    sonarClients.set(ctx, client);
  }
  return client;
}

/** The name of the main branch of the patient's SonarQube project, asked once per patient; never guessed. */
export function mainBranchOf(ctx: PatientCtx): Promise<SonarResult<string>> {
  const { sonar } = ctx.patient;
  if (sonar === undefined) return Promise.resolve({ ok: false, kind: 'not-found', detail: 'the patient has no SonarQube project' });
  let found = mainBranches.get(ctx);
  if (found === undefined) {
    found = sonarClientFor(ctx).mainBranch(sonar.projectKey, ctx.config.stopAt);
    mainBranches.set(ctx, found);
  }
  return found;
}

/** The `sonar` job of the witness workflow: only for the head of a fix of a patient that has a SonarQube project, once its main branch is known. */
export function sonarJobFor(ctx: PatientCtx, headSha: string, fix: FixTarget | undefined, mainBranch: string | undefined): SonarJobInput | undefined {
  const { sonar } = ctx.patient;
  if (sonar === undefined || fix === undefined || mainBranch === undefined) return undefined;
  return { organization: sonar.organization, projectKey: sonar.projectKey, mainBranch, baseRevision: fix.baseSha, revision: headSha };
}

/** The main branch for the witness of a fix head; `undefined` (no sonar job) when there is no project, no fix or the lookup failed. */
async function mainBranchFor(ctx: PatientCtx, fix: FixTarget | undefined): Promise<string | undefined> {
  if (ctx.patient.sonar === undefined || fix === undefined) return undefined;
  const found = await mainBranchOf(ctx);
  return found.ok ? found.value : undefined;
}

function witnessInput(ctx: PatientCtx, prepared: Prepared, windows: IntakeResult, sonar?: SonarJobInput) {
  const { config } = ctx;
  const { github } = config;
  const token = tokenFromEnv(config.env);
  return {
    upstream: ctx.patient.upstream,
    sha: prepared.sha,
    repoDir: ctx.repoDir,
    journalDir: config.paths.journalDir,
    client: createGithubClient({ ...github.client, token, ...(github.baseUrl === undefined ? {} : { baseUrl: github.baseUrl }) }),
    workflow: renderWorkflow({
      packageManager: prepared.packageManager,
      winshiftRef: github.winshiftRef,
      ...(ctx.patient.packageDir === undefined ? {} : { packageDir: ctx.patient.packageDir }),
      ...(prepared.yarn === undefined ? {} : { yarn: prepared.yarn }),
      ...(ctx.patient.installScripts === true ? { installScripts: true } : {}),
      ...(prepared.lockfile === undefined ? { unlocked: true } : {}),
      ...(sonar === undefined ? {} : { sonar }),
    }),
    windows,
    token,
    takeOver: true,
    ...(github.pushUrl === undefined ? {} : { pushUrl: github.pushUrl }),
    ...(github.fork === undefined ? {} : { fork: github.fork }),
    ...(github.wait === undefined ? {} : { wait: github.wait }),
  };
}

/** Build the Linux witness for a commit of the patient (used by the Witness step and, per fix head, by the Inspector). */
export function linuxWitnessFor(ctx: PatientCtx, prepared: Prepared): (headSha: string, windows: IntakeResult, fix?: FixTarget) => Promise<WitnessReport> {
  return async (headSha, windows, fix) => runWitness({ ...witnessInput(ctx, prepared, windows, sonarJobFor(ctx, headSha, fix, await mainBranchFor(ctx, fix))), sha: headSha });
}

export async function witnessStep(ctx: PatientCtx): Promise<WitnessStepResult | { skipped: string }> {
  const found = await ctx.store.read<{ clusters: Cluster[] } | { skipped: string }>('clusters');
  const intake = await completedIntake(ctx);
  if (found === undefined || 'skipped' in found || typeof intake === 'string') return { skipped: 'nothing to witness' };
  if (found.clusters.length === 0) return { skipped: 'no cluster' };
  const prepared = await ctx.store.read<Prepared>('prepare');
  if (prepared === undefined) throw new Error('the prepare result is missing');
  const deterministic = found.clusters.flatMap((cluster) => [...cluster.failures, ...cluster.knockOn]);
  const report = await linuxWitnessFor(ctx, prepared)(prepared.sha, { ...intake, failures: deterministic });
  if (report.status === 'failed') throw new Error(`the witness failed at ${report.step}: ${report.detail}`);
  if (report.comparison.status !== 'compared') throw new Error(report.comparison.detail);
  const { comparison } = report;
  const windowsOnly = comparison.failures.filter((item) => item.label === 'windows-only').map((item) => testKey(item.failure));
  ctx.config.log.event('witness.done', { repo: ctx.patient.upstream, runId: report.runId, conclusion: report.conclusion, branch: report.branch, linuxStatus: comparison.linuxStatus, windowsOnly: comparison.counts['windows-only'], failsEverywhere: comparison.counts['fails-everywhere'], notRunOnLinux: comparison.counts['not-run-on-linux'] });
  return { report, windowsOnly, linuxOnly: comparison.linuxOnly.map(testKey) };
}
