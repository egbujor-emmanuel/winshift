/**
 * A pass over a new upstream commit: prepare -> intake -> flaky -> clusters -> witness in the pass's own store, each
 * stored when it finishes (`onceInRound`), so a pass killed in the middle resumes at its first unfinished step.
 */
import type { Cluster } from '../diagnose/cluster.ts';
import { testKey } from '../witness/compare.ts';
import { clustersStep, completedIntake, flakyStep, intakeStep, prepareStep, witnessStep } from './patient-steps.ts';
import type { PatientCtx, WitnessStepResult } from './patient-steps.ts';
import { onceInRound } from './watch-state.ts';

const PASS_STEPS: ReadonlyArray<readonly [string, (ctx: PatientCtx) => Promise<unknown>]> = [
  ['prepare', prepareStep],
  ['intake', intakeStep],
  ['flaky', flakyStep],
  ['clusters', clustersStep],
  ['witness', witnessStep],
];

export interface PassFindings {
  /** `testKey` of every test that fails on Windows in the pass. */
  failing: Set<string>;
  windowsOnly: string[];
  clusters: Cluster[];
}

/** Run the five steps for the pass context; returns what they found, or why the Intake gave nothing to compare. */
export async function runPass(sub: PatientCtx): Promise<PassFindings | string> {
  for (const [name, body] of PASS_STEPS) {
    sub.config.phase(`${sub.patient.upstream} upstream ${name}`);
    await onceInRound(sub.store, name, () => body(sub));
  }
  const intake = await completedIntake(sub);
  if (typeof intake === 'string') return intake;
  const found = await sub.store.read<{ clusters?: Cluster[] }>('clusters');
  const witness = await sub.store.read<WitnessStepResult | { skipped: string }>('witness');
  const windows = witness === undefined || 'skipped' in witness ? [] : witness.windowsOnly;
  return { failing: new Set(intake.failures.map(testKey)), windowsOnly: windows, clusters: found?.clusters ?? [] };
}
