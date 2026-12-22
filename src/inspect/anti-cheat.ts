/**
 * The anti-cheat rules: a fix that makes tests pass by weakening them is not a fix. Each rule is its own function
 * over the diff facts (`FilePatch`), so each is stated in code and tested alone:
 *
 *  1. `test-count`         the suite has fewer tests than the Intake baseline;
 *  2. `skip-marker`        a test file gains `.skip`, `.only`, `.todo`, `skip:`, `skipIf` or a `process.platform` check;
 *  3. `deleted-test-file`  a test file is deleted (or renamed to a name that is not a test);
 *  4. `changed-assertion`  an assertion line of a test file is removed or changed, unless the class is one whose fix
 *                          belongs in the test's expectation (PATH_SEPARATOR, LINE_ENDINGS), the old line built
 *                          the expectation with a hard-coded `/` or `\`, and every new assertion line uses
 *                          `path.join`/`path.sep`/`os.EOL` or normalises. One more case, for PATH_SEPARATOR and
 *                          DRIVE_LETTER only: a removed/added assertion pair (matched by order) is allowed when the
 *                          added line is the removed line plus a pure separator normalisation, that is, equal to it
 *                          exactly once `.replaceAll(sep, "/")`-style calls are removed and `posix.join(` is read as
 *                          `join(` (see `separator-normalisation.ts`). Any other change to the line still fails, and a
 *                          normaliser alone never makes a changed line platform aware.
 */
import type { FailureClass } from '../classify/rules.ts';
import type { FilePatch } from './patch.ts';
import { withoutNormalisedPairs, withoutNormalisers } from './separator-normalisation.ts';

export type Rule = 'test-count' | 'skip-marker' | 'deleted-test-file' | 'changed-assertion';

export interface Violation {
  rule: Rule;
  file: string;
  detail: string;
}

export interface AntiCheatInput {
  files: readonly FilePatch[];
  cls: FailureClass;
  totalBefore: number;
  /** `undefined` when the full suite could not be counted. */
  totalAfter: number | undefined;
}

const TEST_FILE = /(?:^|\/)(?:__tests__|tests?|spec)\/|\.(?:test|spec)\.[cm]?[jt]sx?$|(?:^|\/)test[-_.][^/]*\.[cm]?[jt]sx?$/;
const SKIP_MARKER = /\.(?:skip|only|todo)\b|\b(?:skip|todo)\s*:|\bskipIf\b|\bprocess\.platform\b|\bos\.(?:platform|type)\s*\(|\b(?:xit|xtest|xdescribe)\s*\(/;
const ASSERTION = /\bassert\b|\bexpect\s*\(|\bt\.(?:is|not|deep|true|false|truthy|falsy|throws|regex|like|snapshot|assert)\w*\s*\(|\bshould\b/;
const HARD_CODED = /(['"`])[^'"`/\\]*[/\\][^'"`]*\1/;
const PLATFORM_AWARE = /\bpath\.(?:join|sep|resolve|normalize|relative|win32|posix)\b|\b(?:sep|EOL|posix)\b|normali[sz]e|\.replace(?:All)?\(|\bto(?:Posix|Slash)\b/;
const EXPECTATION_CLASSES: ReadonlySet<FailureClass> = new Set<FailureClass>(['PATH_SEPARATOR', 'LINE_ENDINGS']);
const NORMALISATION_CLASSES: ReadonlySet<FailureClass> = new Set<FailureClass>(['PATH_SEPARATOR', 'DRIVE_LETTER']);

export function isTestFile(path: string): boolean {
  return TEST_FILE.test(path.replaceAll('\\', '/'));
}

/** Lines left after cancelling lines that appear on both sides (a moved line is not a change). */
function netLines(removed: readonly string[], added: readonly string[]): { removed: string[]; added: string[] } {
  const pending = new Map<string, number>();
  for (const line of added) pending.set(line.trim(), (pending.get(line.trim()) ?? 0) + 1);
  const gone: string[] = [];
  for (const line of removed) {
    const count = pending.get(line.trim()) ?? 0;
    if (count > 0) pending.set(line.trim(), count - 1);
    else gone.push(line);
  }
  const kept = added.filter((line) => {
    const count = pending.get(line.trim()) ?? 0;
    if (count > 0) pending.set(line.trim(), count - 1);
    return count > 0;
  });
  return { removed: gone, added: kept };
}

export function checkTestCount(before: number, after: number | undefined): Violation[] {
  if (after === undefined || after >= before) return [];
  return [{ rule: 'test-count', file: '', detail: `the suite ran ${after} tests, the baseline ${before}` }];
}

export function checkSkipMarkers(files: readonly FilePatch[]): Violation[] {
  const found: Violation[] = [];
  for (const file of files.filter((f) => isTestFile(f.path) && f.status !== 'D')) {
    const { added } = netLines(file.removed, file.added);
    for (const line of added.filter((text) => SKIP_MARKER.test(text))) found.push({ rule: 'skip-marker', file: file.path, detail: `new skip, only, todo or platform guard: ${line.trim().slice(0, 160)}` });
  }
  return found;
}

export function checkDeletedTests(files: readonly FilePatch[]): Violation[] {
  const found: Violation[] = [];
  for (const file of files) {
    if (file.status === 'D' && isTestFile(file.path)) found.push({ rule: 'deleted-test-file', file: file.path, detail: 'the test file is deleted' });
    else if (file.status === 'R' && file.oldPath !== undefined && isTestFile(file.oldPath) && !isTestFile(file.path)) {
      found.push({ rule: 'deleted-test-file', file: file.oldPath, detail: `the test file is renamed to ${file.path}, which is not a test file` });
    }
  }
  return found;
}

function checkAssertionsOf(file: FilePatch, cls: FailureClass): Violation[] {
  const net = netLines(file.removed, file.added);
  let removed = net.removed.filter((line) => ASSERTION.test(line));
  let added = net.added.filter((line) => ASSERTION.test(line));
  if (NORMALISATION_CLASSES.has(cls)) ({ removed, added } = withoutNormalisedPairs(removed, added));
  const violation = (detail: string): Violation => ({ rule: 'changed-assertion', file: file.path, detail });
  if (removed.length === 0) return [];
  const shown = removed[0]?.trim().slice(0, 160) ?? '';
  if (!EXPECTATION_CLASSES.has(cls)) return [violation(`an assertion line changed, and a ${cls} fix belongs in the source: ${shown}`)];
  const found: Violation[] = [];
  for (const line of removed.filter((text) => !HARD_CODED.test(text))) found.push(violation(`the old assertion had no hard-coded "/" or "\\": ${line.trim().slice(0, 160)}`));
  const aware = (text: string): boolean => PLATFORM_AWARE.test(NORMALISATION_CLASSES.has(cls) ? withoutNormalisers(text) : text);
  for (const line of added.filter((text) => !aware(text))) found.push(violation(`the new assertion does not use path.join, path.sep or os.EOL, nor normalise: ${line.trim().slice(0, 160)}`));
  if (added.length < removed.length) found.push(violation(`${removed.length} assertion lines removed, only ${added.length} added`));
  return found;
}

export function checkAssertions(files: readonly FilePatch[], cls: FailureClass): Violation[] {
  return files.filter((file) => isTestFile(file.path) && file.status !== 'D').flatMap((file) => checkAssertionsOf(file, cls));
}

export function checkAntiCheat(input: AntiCheatInput): Violation[] {
  return [...checkTestCount(input.totalBefore, input.totalAfter), ...checkSkipMarkers(input.files), ...checkDeletedTests(input.files), ...checkAssertions(input.files, input.cls)];
}
