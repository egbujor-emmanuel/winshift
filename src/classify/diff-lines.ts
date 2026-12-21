/**
 * The `-` and `+` lines of a test runner's diff, paired by position.
 *
 * Two values can differ in many places while one removed line and the added
 * line at the same position differ only by `\` against `/`. Reads each line
 * once; the number of lines considered is bounded.
 */

import { separatorPair } from './scan.ts';

export interface DiffHunk {
  removed: string[];
  added: string[];
}

const MAX_DIFF_LINES = 2000;
// `- Expected` / `+ Received`: the legend of a diff, not a line of it.
const LEGEND = /^[-+] (?:Expected|Received|Snapshot)\b/;

/** Hunks of a diff (split at `@@` lines); each holds its `-` lines and `+` lines without the marker. */
export function parseDiff(diff: string | undefined): DiffHunk[] {
  if (diff === undefined) return [];
  const hunks: DiffHunk[] = [];
  let current: DiffHunk = { removed: [], added: [] };
  let seen = 0;
  for (const line of diff.split('\n')) {
    if (line.startsWith('@@')) {
      hunks.push(current);
      current = { removed: [], added: [] };
    } else if (!LEGEND.test(line) && (line.startsWith('-') || line.startsWith('+'))) {
      if (++seen > MAX_DIFF_LINES) break;
      (line.startsWith('-') ? current.removed : current.added).push(line.slice(1).trim());
    }
  }
  hunks.push(current);
  return hunks;
}

/** The backslash token of the first removed/added pair at the same position that differs only by separator. */
export function separatorInDiffLines(hunks: readonly DiffHunk[]): string | undefined {
  for (const { removed, added } of hunks) {
    const pairs = Math.min(removed.length, added.length);
    for (let index = 0; index < pairs; index++) {
      const found = separatorPair(removed[index], added[index]);
      if (found !== undefined) return found;
    }
  }
  return undefined;
}
