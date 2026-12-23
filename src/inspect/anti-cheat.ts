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
 *                          normaliser alone never makes a changed line platform aware;
 *  5. `raised-timeout`     any changed file, test or not, adds or raises a test or hook timeout (`testTimeout`, `jest.setTimeout`,
 *                          `this.timeout`, a `timeout` option, `--testTimeout`, an `ava`/`mocha` timeout key; see `timeouts.ts`);
 *                          a lower or removed one is fine;
 *  6. `runner-config`      a test runner config file is added, or changed by more than a pure path or line-ending
 *                          normalisation (see `runner-config.ts`).
 *
 * Rules 5 and 6 read the whole diff of the fix against the patient commit, not only its test files.
 */
import type { FailureClass } from '../classify/rules.ts';
import { netLines } from './net-lines.ts';
import type { FilePatch } from './patch.ts';
import { runnerConfigProblem } from './runner-config.ts';
import { withoutNormalisedPairs, withoutNormalisers } from './separator-normalisation.ts';
import { isTestFile } from './test-file.ts';
import { raisedTimeouts, showTimeout } from './timeouts.ts';

export { isTestFile };

export type Rule = 'test-count' | 'skip-marker' | 'deleted-test-file' | 'changed-assertion' | 'raised-timeout' | 'runner-config';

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

const SKIP_MARKER = /\.(?:skip|only|todo)\b|\b(?:skip|todo)\s*:|\bskipIf\b|\bprocess\.platform\b|\bos\.(?:platform|type)\s*\(|\b(?:xit|xtest|xdescribe)\s*\(/;
const ASSERTION = /\bassert\b|\bexpect\s*\(|\bt\.(?:is|not|deep|true|false|truthy|falsy|throws|regex|like|snapshot|assert)\w*\s*\(|\bshould\b/;
const HARD_CODED = /(['"`])[^'"`/\\]*[/\\][^'"`]*\1/;
const PLATFORM_AWARE = /\bpath\.(?:join|sep|resolve|normalize|relative|win32|posix)\b|\b(?:sep|EOL|posix)\b|normali[sz]e|\.replace(?:All)?\(|\bto(?:Posix|Slash)\b/;
const EXPECTATION_CLASSES: ReadonlySet<FailureClass> = new Set<FailureClass>(['PATH_SEPARATOR', 'LINE_ENDINGS']);
const NORMALISATION_CLASSES: ReadonlySet<FailureClass> = new Set<FailureClass>(['PATH_SEPARATOR', 'DRIVE_LETTER']);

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

/** Rule 5: any changed file, test or not, that adds or raises a test or hook timeout. A lower or removed timeout is fine. */
export function checkRaisedTimeouts(files: readonly FilePatch[]): Violation[] {
  return files.flatMap((file) => raisedTimeouts(file).map((raised): Violation => ({
    rule: 'raised-timeout',
    file: file.path,
    detail: `${raised.line === undefined ? '' : `line ${raised.line} `}raises ${raised.key} to ${showTimeout(raised.ms)}: ${raised.text}. A timeout is never a Windows fix: find why the test is slow and fix that`,
  })));
}

/** Rule 6: a test runner config file is added, or changed by more than a pure path or line-ending normalisation. */
export function checkRunnerConfig(files: readonly FilePatch[], cls: FailureClass): Violation[] {
  return files.flatMap((file) => {
    const problem = runnerConfigProblem(file, cls);
    return problem === undefined ? [] : [{ rule: 'runner-config', file: file.path, detail: `${problem}. Fix the cause, not the runner` } satisfies Violation];
  });
}

export function checkAntiCheat(input: AntiCheatInput): Violation[] {
  return [
    ...checkTestCount(input.totalBefore, input.totalAfter),
    ...checkSkipMarkers(input.files),
    ...checkDeletedTests(input.files),
    ...checkAssertions(input.files, input.cls),
    ...checkRaisedTimeouts(input.files),
    ...checkRunnerConfig(input.files, input.cls),
  ];
}
