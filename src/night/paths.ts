/**
 * Where a night keeps things, resolved once to absolute paths from the working directory:
 *
 *   <work>/.winshift/patients/<repo>   the patient clones
 *   <work>/.winshift/worktrees/<repo>/<cluster-id>   the fix worktrees
 *   <work>/.winshift/state             checkpoints, the lock, `night.json`, one directory per patient
 *   <work>/.winshift/journal           the Omega tool journal and the side-effect journal
 *   <work>/runs/<YYYY-MM-DD>           `night.log`, `events.jsonl`, evidence and the report
 */
import { join, resolve } from 'node:path';
import { parseRepoName } from '../witness/repo-name.ts';

export interface NightPaths {
  workDir: string;
  date: string;
  patientsDir: string;
  worktreesDir: string;
  stateDir: string;
  journalDir: string;
  runDir: string;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

export function assertDate(date: string): void {
  if (!DATE.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`))) {
    throw new Error(`invalid date ${JSON.stringify(date)}: use YYYY-MM-DD`);
  }
}

/** The local calendar day of `now`, as `YYYY-MM-DD`. */
export function localDate(now: Date): string {
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

export function nightPaths(workDir: string, date: string): NightPaths {
  assertDate(date);
  const work = resolve(workDir);
  const root = join(work, '.winshift');
  return { workDir: work, date, patientsDir: join(root, 'patients'), worktreesDir: join(root, 'worktrees'), stateDir: join(root, 'state'), journalDir: join(root, 'journal'), runDir: join(work, 'runs', date) };
}

/** The directory name of a patient: its repository name. Two owners with one repo name are refused by the caller. */
export function patientSlug(upstream: string): string {
  return parseRepoName(upstream).repo;
}

export function patientDir(paths: NightPaths, upstream: string): string {
  return join(paths.patientsDir, patientSlug(upstream));
}

/** The workflow run id of a patient on a night. */
export function patientRunId(date: string, upstream: string): string {
  return `night-${date}-${patientSlug(upstream)}`;
}

export function patientStateDir(paths: NightPaths, upstream: string): string {
  return join(paths.stateDir, 'patients', paths.date, patientSlug(upstream));
}
