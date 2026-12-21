/**
 * Tell flaky failures from deterministic ones. A Windows failure counts as real only when it fails in the original
 * run and in two reruns of just its test files, with the same runner and reporter as Intake. The second rerun
 * covers only the files that still have a candidate. A rerun that cannot be completed proves nothing, so the
 * failures it leaves open are `flaky` with the reason: they are reported and never sent to the Fixer.
 */
import { join } from 'node:path';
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

function filesOf(candidates: readonly Candidate[]): string[] {
  return [...new Set(candidates.map((candidate) => candidate.failure.file))];
}

function describe(result: IntakeResult): string {
  return result.status === 'completed' ? '' : `the rerun ended as ${result.status}`;
}

async function rerun(projectDir: string, runDir: string, index: number, files: string[], options: CommandOptions): Promise<{ record: RerunRecord; result?: IntakeResult }> {
  try {
    const result = await runIntake(projectDir, join(runDir, `rerun-${index}`), { ...options, files });
    const evidence = 'evidence' in result ? result.evidence : undefined;
    const record: RerunRecord = { index, files, status: result.status, ...(evidence === undefined ? {} : { evidence }) };
    return { record: describe(result) === '' ? record : { ...record, detail: describe(result) }, result };
  } catch (error) {
    return { record: { index, files, status: 'invalid-request', detail: error instanceof Error ? error.message : String(error) } };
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
  const flaky: FlakyFailure[] = failures.filter((failure) => failure.file === '').map((failure) => ({ failure, failedRuns: 1, reason: 'the report names no test file to rerun' }));
  let alive: Candidate[] = failures.filter((failure) => failure.file !== '').map((failure) => ({ failure, failedRuns: 1 }));
  const records: RerunRecord[] = [];
  for (let index = 1; index <= reruns && alive.length > 0; index++) {
    const { record, result } = await rerun(projectDir, runDir, index, filesOf(alive), options);
    records.push(record);
    if (result?.status !== 'completed') {
      flaky.push(...alive.map(({ failure, failedRuns }) => ({ failure, failedRuns, reason: `rerun ${index} could not be completed: ${record.detail ?? record.status}` })));
      alive = [];
      break;
    }
    const failing = new Set(result.failures.map(testKey));
    const still: Candidate[] = [];
    for (const candidate of alive) {
      if (failing.has(testKey(candidate.failure))) still.push({ ...candidate, failedRuns: candidate.failedRuns + 1 });
      else flaky.push({ failure: candidate.failure, failedRuns: candidate.failedRuns, reason: `passed in rerun ${index}` });
    }
    alive = still;
  }
  return { deterministic: alive.map((candidate) => candidate.failure), flaky, reruns: records };
}
