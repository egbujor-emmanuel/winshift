/**
 * The plain words the night board shows for times and for a pulled plug. Pure; times are UTC.
 *
 * @typedef {{ from: number, to: number, completedStepIds: string[], nextStepIds: string[] }} PluggedGap
 */

/** How the workflow's step ids read in a sentence. Steps that are only plumbing are left out. @type {Readonly<Record<string, string>>} */
const STEP_WORDS = { prepare: 'prepare', intake: 'intake', flaky: 'flaky rerun', clusters: 'diagnose', witness: 'witness', repair: 'repair', report: 'report' };

/** `19:46`, in UTC. @type {(t: number) => string} */
export const formatClock = (t) => new Date(t).toISOString().slice(11, 16);

/** `2 h 28 min`, `1 min 12 s` or `12 s`; never a negative time. @type {(ms: number) => string} */
export function formatDuration(ms) {
  const seconds = Math.max(0, Math.round(ms / 1000));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const rest = seconds % 60;
  if (hours > 0) return `${hours} h ${minutes} min`;
  if (minutes > 0) return rest > 0 ? `${minutes} min ${rest} s` : `${minutes} min`;
  return `${rest} s`;
}

/**
 * The sentence at the end of the night, from the run's totals.
 * @param {{ accepted: number, needsPerson: number }} totals
 * @returns {string}
 */
export function morningSentence({ accepted, needsPerson }) {
  const fixes = `${accepted} ${accepted === 1 ? 'fix is' : 'fixes are'} waiting for review as draft pull requests.`;
  return needsPerson > 0 ? `${fixes} ${needsPerson} ${needsPerson === 1 ? 'cluster needs' : 'clusters need'} a person.` : fixes;
}

/** `a`, `a and b`, `a, b and c`. @type {(items: readonly string[]) => string} */
const joinWords = (items) => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`);

/** @type {(ids: readonly string[]) => string[]} */
const stepWords = (ids) => ids.flatMap((id) => (Object.hasOwn(STEP_WORDS, id) ? [STEP_WORDS[id]] : []));

/**
 * The two sentences for a pulled plug, from the gap's real times and step ids.
 * @param {PluggedGap} gap
 * @returns {{ stopped: string, resumed: string }}
 */
export function gapSentences(gap) {
  const kept = stepWords(gap.completedStepIds);
  const next = stepWords(gap.nextStepIds)[0];
  const keptText = kept.length > 0 ? ` ${joinWords(kept)} kept.` : '';
  const nextText = next ? ` ${next.charAt(0).toUpperCase()}${next.slice(1)} next.` : '';
  return {
    stopped: `Night stopped at ${formatClock(gap.from)}. Down for ${formatDuration(gap.to - gap.from)}.`,
    resumed: `Resumed from the checkpoint:${keptText}${nextText}`.replace(/:$/, '.'),
  };
}
