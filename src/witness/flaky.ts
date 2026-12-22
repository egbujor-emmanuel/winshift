/**
 * Tell flaky failures from deterministic ones. A Windows failure counts as real only when it fails in the original
 * run and in two reruns of just its test files, with the same runner and reporter as Intake. The second rerun
 * covers only the files that still have a candidate. A failure whose report names no file is rerun by running the whole
 * suite and matching its title. A rerun that cannot be completed proves nothing, so the
 * failures it leaves open are `flaky` with the reason: they are reported and never sent to the Fixer.
 */
import { join } from 'node:path';
import { wholeSuite } from '../intake/command.ts';
import type { CommandOptions } from '../intake/command.ts';
import { runIntake } from '../intake/run.ts';
import type { ClassifiedFailure, Evidence, IntakeResult } from '../intake/run.ts';
import { testKey } from './compare.ts';

export const DEFAULT_RERUNS = 2;

export interface FlakyFailure {
  failure: ClassifiedFailure;
  /** In how many of the runs (the original included) the test failed. */
  failedRuns: number;
  reason: string;
}

export interface RerunRecord {
  index: number;
  files: string[];
  /** The rerun ran the whole suite, because a failure to confirm has no test file. */
  wholeSuite?: true;
  status: IntakeResult['status'] | 'invalid-request';
  detail?: string;
  evidence?: Evidence;
}

export interface FlakyReport {
  deterministic: ClassifiedFailure[];
  flaky: FlakyFailure[];
  reruns: RerunRecord[];
}

interface Candidate {
  failure: ClassifiedFailure;
  failedRuns: number;
}

/** The files that still have a candidate; a file-less candidate is not one of them. */
function filesOf(candidates: readonly Candidate[]): string[] {
  return [...new Set(candidates.map((candidate) => candidate.failure.file).filter((file) => file !== ''))];
}

/** A candidate the report gave no file is found again by its title alone, in a run of the whole suite. */
function failsAgain(candidate: Candidate, keys: ReadonlySet<string>, titles: ReadonlySet<string>): boolean {
  return candidate.failure.file === '' ? titles.has(candidate.failure.title) : keys.has(testKey(candidate.failure));
}

function describe(result: IntakeResult): string {
  return result.status === 'completed' ? '' : `the rerun ended as ${result.status}`;
}

async function rerun(projectDir: string, runDir: string, index: number, alive: readonly Candidate[], options: CommandOptions): Promise<{ record: RerunRecord; result?: IntakeResult }> {
  const files = filesOf(alive);
  const whole = alive.some((candidate) => candidate.failure.file === '');
  const base: RerunRecord = { index, files, ...(whole ? { wholeSuite: true as const } : {}), status: 'invalid-request' };
  try {
    const result = await runIntake(projectDir, join(runDir, `rerun-${index}`), whole ? wholeSuite(options) : { ...options, files });
    const evidence = 'evidence' in result ? result.evidence : undefined;
    const record: RerunRecord = { ...base, status: result.status, ...(evidence === undefined ? {} : { evidence }) };
    return { record: describe(result) === '' ? record : { ...record, detail: describe(result) }, result };
  } catch (error) {
    return { record: { ...base, detail: error instanceof Error ? error.message : String(error) } };
  }
}

/**
 * Rerun the failing files of `failures` (all from one Windows run) `reruns` more times.
 * Never throws for a runner problem: the outcome is in the report.
 */
export async function confirmFailures(
  projectDir: string,
  runDir: string,
  failures: readonly ClassifiedFailure[],
  options: CommandOptions,
  reruns: number = DEFAULT_RERUNS,
): Promise<FlakyReport> {
  const flaky: FlakyFailure[] = [];
  let alive: Candidate[] = failures.map((failure) => ({ failure, failedRuns: 1 }));
  const records: RerunRecord[] = [];
  for (let index = 1; index <= reruns && alive.length > 0; index++) {
    const { record, result } = await rerun(projectDir, runDir, index, alive, options);
    records.push(record);
    if (result?.status !== 'completed') {
      flaky.push(...alive.map(({ failure, failedRuns }) => ({ failure, failedRuns, reason: `rerun ${index} could not be completed: ${record.detail ?? record.status}` })));
      alive = [];
      break;
    }
    const failing = new Set(result.failures.map(testKey));
    const failingTitles = new Set(result.failures.map((failure) => failure.title));
    const still: Candidate[] = [];
    for (const candidate of alive) {
      if (failsAgain(candidate, failing, failingTitles)) still.push({ ...candidate, failedRuns: candidate.failedRuns + 1 });
      else flaky.push({ failure: candidate.failure, failedRuns: candidate.failedRuns, reason: `passed in rerun ${index}` });
    }
    alive = still;
  }
  return { deterministic: alive.map((candidate) => candidate.failure), flaky, reruns: records };
}
