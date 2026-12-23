import type { AgentName, Span } from '../data/view';
import { COLORS } from '../night/sceneMath';

/** One line for what each agent does, as a maintainer would say it. */
export const JOBS: Readonly<Record<AgentName, string>> = {
  Intake: 'runs the tests on Windows',
  'Flaky rerun': 'reruns the failures to throw out luck',
  Diagnostician: 'groups failures by cause',
  'Linux witness': 'runs the same tests on Linux',
  Fixer: 'writes the fix in its own worktree',
  Inspector: 'reruns, checks nothing was weakened, confirms on Linux',
  Reporter: 'opens the draft pull request',
};

/** The name of the Fixer row. */
export const DISPLAY: Readonly<Record<AgentName, string>> = {
  Intake: 'Intake',
  'Flaky rerun': 'Flaky rerun',
  Diagnostician: 'Diagnostician',
  'Linux witness': 'Linux witness',
  Fixer: 'Fixer (Tirion)',
  Inspector: 'Inspector',
  Reporter: 'Reporter',
};

/** Which events belong to which agent, for the list under the lanes. */
export const AGENT_KINDS: Readonly<Record<AgentName, readonly string[]>> = {
  Intake: ['patient.start', 'prepare.done', 'install.unlocked', 'intake.byproducts_excluded', 'intake.done'],
  'Flaky rerun': ['flaky.done'],
  Diagnostician: ['clusters.found'],
  'Linux witness': ['witness.done'],
  Fixer: ['repair.fix', 'repair.end', 'cluster.result', 'cluster.fixed_upstream', 'watch.retry', 'quota.sleep'],
  Inspector: ['repair.inspect'],
  Reporter: ['pr.opened', 'pr.conflict', 'pr.rechecked', 'pr.tidied', 'watch.round', 'watch.round_done', 'patient.done'],
};

export type RowStatus = 'queued' | 'running' | 'done';

export const STATUS_WORDS: Readonly<Record<RowStatus, string>> = { queued: 'Queued', running: 'Running', done: 'Done' };

/** Queued, running or done at the playhead: scrubbing back un-runs a row. */
export function rowStatus(spans: readonly Span[], playhead: number): RowStatus {
  if (spans.some((s) => playhead >= s.start && playhead < s.end)) return 'running';
  const ended = spans.some((s) => s.end <= playhead);
  const ahead = spans.some((s) => s.start > playhead);
  return ended && !ahead ? 'done' : 'queued';
}

/** How much of a span the playhead has covered, 0 to 1. */
export const fillOf = (span: Span, playhead: number): number => {
  if (span.end <= span.start) return playhead >= span.end ? 1 : 0;
  return Math.min(1, Math.max(0, (playhead - span.start) / (span.end - span.start)));
};

/** Rejected Inspector bars are Windows red, accepted ones Linux blue; the bar the playhead is in is dawn. */
export function barColor(span: Span, playhead: number): string {
  if (playhead >= span.start && playhead < span.end) return COLORS.dawn;
  if (span.status === 'rejected' || span.status === 'failed') return COLORS.fail;
  if (span.status === 'accepted' || span.agent === 'Linux witness') return COLORS.pass;
  return COLORS.slate;
}
