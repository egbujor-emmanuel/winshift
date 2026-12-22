/**
 * Label every failure of the Windows run by what the Linux run says. Tests are matched by `file` and full title.
 * A Linux result lists failures only, so a test the Linux run never ran cannot be told from one that passed: when
 * the Linux run did not complete, or ran no test at all, every Windows failure is `not-run-on-linux`.
 */
import type { ClassifiedFailure, IntakeResult } from '../intake/run.ts';
import type { WitnessFile } from './result.ts';
import { WINSHIFT_CHECKOUT_DIR } from './workflow.ts';

/** Directories WinShift may be checked out into: the current one and the nested one of the first witness run. */
const WINSHIFT_DIRS = [WINSHIFT_CHECKOUT_DIR, `.${WINSHIFT_CHECKOUT_DIR}`];

/** True when a failure's file lies inside the WinShift checkout, not the patient. */
export function isWinshiftFile(file: string): boolean {
  const normalized = file.replaceAll('\\', '/').replace(/^(?:\.\/)+/, '');
  return WINSHIFT_DIRS.some((dir) => normalized.startsWith(`${dir}/`));
}

export type WitnessLabel = 'windows-only' | 'fails-everywhere' | 'not-run-on-linux';

export interface LabeledFailure {
  label: WitnessLabel;
  failure: ClassifiedFailure;
}

export type Comparison =
  | {
      status: 'compared';
      /** What the Linux run reported: `completed`, or the status that stopped it. */
      linuxStatus: WitnessFile['status'];
      failures: LabeledFailure[];
      /** Failures that happen on Linux only, WinShift's own files excluded. */
      linuxOnly: ClassifiedFailure[];
      /** Linux-only failures in the WinShift checkout: a `witness-contamination` problem, never a patient failure. */
      contamination: ClassifiedFailure[];
      counts: Record<WitnessLabel, number>;
    }
  | { status: 'windows-incomplete'; detail: string };

type Completed = Extract<IntakeResult, { status: 'completed' }>;

/** The identity of a test across runs: its file and full title. */
export function testKey(failure: { file: string; title: string }): string {
  return JSON.stringify([failure.file, failure.title]);
}

function label(linux: Completed | undefined, linuxKeys: ReadonlySet<string>, failure: ClassifiedFailure): WitnessLabel {
  if (linux === undefined || linux.totals.total === 0) return 'not-run-on-linux';
  return linuxKeys.has(testKey(failure)) ? 'fails-everywhere' : 'windows-only';
}

export function compareRuns(windows: IntakeResult, linux: WitnessFile): Comparison {
  if (windows.status !== 'completed') {
    return { status: 'windows-incomplete', detail: `the Windows run did not complete (${windows.status})` };
  }
  const done = linux.status === 'completed' ? (linux as Completed) : undefined;
  const linuxKeys = new Set((done?.failures ?? []).map(testKey));
  const windowsKeys = new Set(windows.failures.map(testKey));
  const failures = windows.failures.map((failure) => ({ label: label(done, linuxKeys, failure), failure }));
  const counts: Record<WitnessLabel, number> = { 'windows-only': 0, 'fails-everywhere': 0, 'not-run-on-linux': 0 };
  for (const item of failures) counts[item.label]++;
  const extra = (done?.failures ?? []).filter((failure) => !windowsKeys.has(testKey(failure)));
  const contamination = extra.filter((failure) => isWinshiftFile(failure.file));
  const linuxOnly = extra.filter((failure) => !isWinshiftFile(failure.file));
  return { status: 'compared', linuxStatus: linux.status, failures, linuxOnly, contamination, counts };
}
