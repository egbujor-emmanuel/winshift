/**
 * The Inspector's four checks on a cluster, as the board shows them. Pure.
 *
 * @typedef {{ round: number, accepted: boolean, failed: string[] }} Inspection
 * @typedef {'passed' | 'failed' | 'pending'} CheckState
 * @typedef {{ id: string, label: string, state: CheckState }} CheckStatus
 */

/** In the order the Inspector runs them. The Linux run happens only when the first three passed. */
export const CHECKS = [
  { id: 'cluster-tests', label: 'Cluster tests' },
  { id: 'full-suite', label: 'Full suite' },
  { id: 'anti-cheat', label: 'Anti-cheat' },
  { id: 'linux-witness', label: 'Linux' },
];

/**
 * Where each check stands after the latest inspection: passed, failed, or not run yet. An accepted inspection passed all four.
 * A rejected one names the checks that failed; the others ran and passed, except Linux, which is skipped after any failure.
 * @param {readonly Inspection[]} inspections a cluster's inspections in round order
 * @returns {CheckStatus[]}
 */
export function checkStates(inspections) {
  const last = inspections.at(-1);
  return CHECKS.map(({ id, label }) => {
    /** @type {CheckState} */
    let state = 'pending';
    if (last?.accepted) state = 'passed';
    else if (last && last.failed.some((name) => name === id || (id === 'linux-witness' && name === 'linux'))) state = 'failed';
    else if (last && id !== 'linux-witness') state = 'passed';
    return { id, label, state };
  });
}
