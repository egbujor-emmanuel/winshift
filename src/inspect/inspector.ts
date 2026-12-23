/**
 * The Inspector: a fix is accepted only when its checks pass, each recorded with evidence paths.
 *
 *  - `cluster-tests`  the cluster's own test files, rerun on Windows, pass;
 *  - `full-suite`     the full Windows suite shows no new failure against the Intake baseline (file and title);
 *                     a new failure is rerun first, so a flaky one is reported and does not reject the fix;
 *  - `anti-cheat`     see `anti-cheat.ts`;
 *  - `linux-witness`  `runWitness` on the fix branch: nothing fails on Linux alone. Run last, only when the rest passed.
 *
 *  - `sonar`         the SonarQube Cloud quality gate of the fix head is `OK` (see `sonar-check.ts`). Run after the witness
 *                     passed, because that push started the analysis; skipped for a patient with no `sonar` project.
 *
 * A fix is accepted when no check failed and the witness passed; a skipped check does not count against it.
 * A check that crashes is a failed check with the reason, never an exception.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Cluster } from '../diagnose/cluster.ts';
import { wholeSuite } from '../intake/command.ts';
import type { CommandOptions } from '../intake/command.ts';
import { runIntake } from '../intake/run.ts';
import type { ClassifiedFailure, Evidence, IntakeResult } from '../intake/run.ts';
import { testKey } from '../witness/compare.ts';
import { git } from '../witness/git.ts';
import { confirmFailures } from '../witness/flaky.ts';
import type { WitnessReport } from '../witness/witness.ts';
import { checkAntiCheat } from './anti-cheat.ts';
import { withRunnerKeys } from './package-keys.ts';
import { diffAgainst, parsePatch } from './patch.ts';
import { sonarStep } from './sonar-check.ts';
import type { SonarInspect, SonarSummary } from './sonar-check.ts';

type Completed = Extract<IntakeResult, { status: 'completed' }>;

export type CheckName = 'cluster-tests' | 'full-suite' | 'anti-cheat' | 'linux-witness' | 'sonar';

export interface CheckResult {
  name: CheckName;
  status: 'passed' | 'failed' | 'skipped';
  detail: string;
  /** What the check found wrong, one line each; these go back to the Fixer. */
  problems: string[];
  /** Files that show how the check came out. */
  evidence: string[];
}

export interface Inspection {
  accepted: boolean;
  headSha: string;
  checks: CheckResult[];
  /** Knock-on tests of the cluster that pass now. */
  knockOnFixed: string[];
  /** The SonarQube gate: its status and the dashboard link of the fix branch. */
  sonar: SonarSummary;
}

/** The fix a witness is run for: its cluster and the patient commit it is a fix of. */
export interface FixTarget {
  clusterId: string;
  baseSha: string;
}

/**
 * Runs the Linux witness for a commit of the fix branch; `windows` is the Windows result to compare with. `fix` is set
 * for the head of a fix, and the witness workflow then also analyses it with SonarQube.
 */
export type LinuxWitness = (headSha: string, windows: IntakeResult, fix?: FixTarget) => Promise<WitnessReport>;

export interface InspectorInput {
  cluster: Cluster;
  /** The patient commit. */
  sha: string;
  /** The head of the fix branch. */
  headSha: string;
  worktreeDir: string;
  runDir: string;
  /** The Intake run at the patient commit. */
  baseline: Completed;
  options: CommandOptions;
  witness: LinuxWitness;
  /** `testKey` of tests that already fail on Linux alone at the patient commit. */
  knownLinuxOnly?: readonly string[];
  /** The patient's SonarQube project; without it the `sonar` check is skipped. */
  sonar?: SonarInspect;
}

const SHOWN = 20;

function pass(name: CheckName, detail: string, evidence: string[] = []): CheckResult {
  return { name, status: 'passed', detail, problems: [], evidence };
}

function fail(name: CheckName, detail: string, problems: string[] = [], evidence: string[] = []): CheckResult {
  return { name, status: 'failed', detail, problems, evidence };
}

function evidencePaths(evidence: Evidence | undefined): string[] {
  if (evidence === undefined) return [];
  return [evidence.stdoutPath, evidence.stderrPath, evidence.reportPath, evidence.evidencePath].filter((path): path is string => path !== undefined);
}

function describe(failure: ClassifiedFailure): string {
  return `${failure.file}: ${failure.title} - ${failure.message.split('\n', 1)[0]?.slice(0, 200) ?? ''}`;
}

function notCompleted(result: IntakeResult): string {
  const detail = 'detail' in result ? `: ${result.detail}` : '';
  return `the Windows run did not complete (${result.status}${detail})`;
}

async function clusterTests(input: InspectorInput): Promise<{ check: CheckResult; knockOnFixed: string[] }> {
  const { cluster } = input;
  const byTitle = cluster.byTitle === true || cluster.files.length === 0;
  const run = await runIntake(input.worktreeDir, join(input.runDir, 'cluster'), byTitle ? wholeSuite(input.options) : { ...input.options, files: cluster.files });
  const evidence = evidencePaths('evidence' in run ? run.evidence : undefined);
  if (run.status !== 'completed') return { check: fail('cluster-tests', notCompleted(run), [], evidence), knockOnFixed: [] };
  if (run.totals.total === 0) return { check: fail('cluster-tests', 'the cluster files ran no test', [], evidence), knockOnFixed: [] };
  const failing = new Set(run.failures.map((failure) => (byTitle ? failure.title : testKey(failure))));
  const failsNow = (failure: ClassifiedFailure): boolean => failing.has(byTitle ? failure.title : testKey(failure));
  const still = cluster.failures.filter(failsNow);
  const knockOnFixed = cluster.knockOn.filter((failure) => !failsNow(failure)).map((failure) => failure.title);
  if (still.length > 0) return { check: fail('cluster-tests', `${still.length} of ${input.cluster.failures.length} cluster tests still fail`, still.slice(0, SHOWN).map(describe), evidence), knockOnFixed };
  return { check: pass('cluster-tests', `${input.cluster.failures.length} cluster tests pass`, evidence), knockOnFixed };
}

async function fullSuite(input: InspectorInput): Promise<{ check: CheckResult; run?: Completed }> {
  const run = await runIntake(input.worktreeDir, join(input.runDir, 'full'), input.options);
  const evidence = evidencePaths('evidence' in run ? run.evidence : undefined);
  if (run.status !== 'completed') return { check: fail('full-suite', notCompleted(run), [], evidence) };
  const known = new Set(input.baseline.failures.map(testKey));
  const fresh = run.failures.filter((failure) => !known.has(testKey(failure)));
  if (fresh.length === 0) return { check: pass('full-suite', `${run.totals.failed} failures, none new against the baseline`, evidence), run };
  const confirmed = await confirmFailures(input.worktreeDir, join(input.runDir, 'full-reruns'), fresh, input.options);
  const reruns = confirmed.reruns.flatMap((rerun) => evidencePaths(rerun.evidence));
  if (confirmed.deterministic.length === 0) return { check: pass('full-suite', `${fresh.length} new failures, all flaky on rerun`, [...evidence, ...reruns]), run };
  return { check: fail('full-suite', `${confirmed.deterministic.length} new failures against the baseline`, confirmed.deterministic.slice(0, SHOWN).map(describe), [...evidence, ...reruns]), run };
}

async function antiCheat(input: InspectorInput, totalAfter: number | undefined): Promise<CheckResult> {
  const diff = await diffAgainst(input.worktreeDir, input.sha);
  await mkdir(input.runDir, { recursive: true });
  const diffPath = join(input.runDir, 'fix.diff');
  await writeFile(diffPath, `${diff}\n`);
  const files = await withRunnerKeys(parsePatch(diff), input.worktreeDir, input.sha);
  const violations = checkAntiCheat({ files, cls: input.cluster.cls, totalBefore: input.baseline.totals.total, totalAfter });
  if (violations.length > 0) return fail('anti-cheat', `${violations.length} violations`, violations.slice(0, SHOWN).map((v) => `${v.rule}${v.file === '' ? '' : ` ${v.file}`}: ${v.detail}`), [diffPath]);
  return pass('anti-cheat', `${files.length} files changed, no test weakened, no timeout raised, no test runner config changed`, [diffPath]);
}

async function linuxWitness(input: InspectorInput, windows: IntakeResult): Promise<CheckResult> {
  const report = await input.witness(input.headSha, windows, { clusterId: input.cluster.id, baseSha: input.sha });
  const reportPath = join(input.runDir, 'witness.json');
  await mkdir(input.runDir, { recursive: true });
  await writeFile(reportPath, JSON.stringify(report, null, 2));
  if (report.status === 'failed') return fail('linux-witness', `the witness failed at ${report.step}: ${report.detail}`, [], [reportPath]);
  const { comparison } = report;
  if (comparison.status !== 'compared') return fail('linux-witness', comparison.detail, [], [reportPath]);
  if (comparison.linuxStatus !== 'completed') return fail('linux-witness', `the Linux run ended as ${comparison.linuxStatus}`, [], [reportPath]);
  const known = new Set(input.knownLinuxOnly ?? []);
  const fresh = comparison.linuxOnly.filter((failure) => !known.has(testKey(failure)));
  if (fresh.length > 0) return fail('linux-witness', `${fresh.length} tests fail on Linux after the fix`, fresh.slice(0, SHOWN).map(describe), [reportPath]);
  return pass('linux-witness', `Linux run ${report.runId} (${report.conclusion}): nothing fails on Linux alone`, [reportPath]);
}

async function guard(name: CheckName, run: () => Promise<CheckResult>): Promise<CheckResult> {
  try {
    return await run();
  } catch (error) {
    return fail(name, `the check crashed: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** The committer date of the patient commit (ISO), or why it could not be read; the sonar check never guesses it. */
async function baseDate(input: InspectorInput): Promise<{ baseCommittedAt: string } | { baseDateError: string }> {
  try {
    const date = await git(['show', '-s', '--format=%cI', input.sha], { cwd: input.worktreeDir });
    if (Number.isNaN(Date.parse(date))) return { baseDateError: `git show gave no date: ${date.slice(0, 100)}` };
    return { baseCommittedAt: date };
  } catch (error) {
    return { baseDateError: error instanceof Error ? error.message : String(error) };
  }
}

export async function inspect(input: InspectorInput): Promise<Inspection> {
  let knockOnFixed: string[] = [];
  const cluster = await guard('cluster-tests', async () => {
    const done = await clusterTests(input);
    knockOnFixed = done.knockOnFixed;
    return done.check;
  });
  let suite: Completed | undefined;
  const full = await guard('full-suite', async () => {
    const done = await fullSuite(input);
    suite = done.run;
    return done.check;
  });
  const cheat = await guard('anti-cheat', () => antiCheat(input, suite?.totals.total));
  const checks = [cluster, full, cheat];
  const ready = checks.every((check) => check.status === 'passed') && suite !== undefined;
  const linux = ready && suite !== undefined ? await guard('linux-witness', () => linuxWitness(input, suite as Completed)) : { name: 'linux-witness' as const, status: 'skipped' as const, detail: 'not run: an earlier check failed', problems: [], evidence: [] };
  checks.push(linux);
  const linuxPassed = linux.status === 'passed';
  const base = input.sonar !== undefined && linuxPassed ? await baseDate(input) : {};
  const gate = await sonarStep({ sonar: input.sonar, clusterId: input.cluster.id, headSha: input.headSha, runDir: input.runDir, linuxPassed, baseSha: input.sha, ...base });
  checks.push(gate.check);
  const accepted = linux.status === 'passed' && checks.every((check) => check.status !== 'failed');
  return { accepted, headSha: input.headSha, checks, knockOnFixed, sonar: gate.summary };
}

/** The checks that need no Linux run, for a fix branch rebased onto a newer upstream commit: the cluster's tests and anti-cheat. */
export async function inspectRebased(input: InspectorInput): Promise<CheckResult[]> {
  const cluster = await guard('cluster-tests', async () => (await clusterTests(input)).check);
  return [cluster, await guard('anti-cheat', () => antiCheat(input, undefined))];
}

/** What goes back to the Fixer: one finding per failed check. */
export function findingsOf(inspection: Inspection): string[] {
  return inspection.checks.filter((check) => check.status === 'failed').map((check) => [`${check.name}: ${check.detail}`, ...check.problems].join('\n'));
}
