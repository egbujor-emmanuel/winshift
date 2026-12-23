/**
 * Anti-cheat rule 5 (`raised-timeout`): the lines of a change that add or raise a test or hook timeout.
 *
 * A timeout fact is a key and a value in milliseconds. Each added line yields its facts, and a fact is fine when an
 * unused removed fact of the same file has the same key and a value that is not lower (a timeout lowered, or the
 * same line moved). Everything else is a raise. A value that is not a plain number counts as a raise, and `0` counts
 * as no limit (Mocha reads `timeout 0` as "never time out").
 *
 * Keys, by where they are looked for:
 *  - any file:          `testTimeout`, `hookTimeout`, `teardownTimeout`, `jest.setTimeout(`, `.timeout(` (Mocha `this.timeout`,
 *                       AVA `t.timeout`; `AbortSignal.timeout` is not a test timeout);
 *  - a test-call line:  `timeout:` on a `test(`, `it(`, `describe(`, `suite(` line, and a number as the call's last argument;
 *  - a bare line:       `timeout:` alone on its line in a test file (the option of a call that spans lines);
 *  - a config file:     any `timeout` key in `package.json` (`ava`, `mocha`), `.mocharc*` and `ava.config.*`;
 *  - `package.json`:    the flags `--testTimeout`, `--test-timeout` and `--timeout`.
 */
import type { FilePatch } from './patch.ts';
import { isTestFile } from './test-file.ts';

export interface RaisedTimeout {
  /** The line number in the new file, when known. */
  line?: number;
  key: string;
  /** The new value in milliseconds: `NaN` when it is not a plain number, `Infinity` for no limit. */
  ms: number;
  text: string;
}

interface Fact {
  key: string;
  ms: number;
  text: string;
}

const NUMBER = /^\s*['"]?(\d[\d_]*(?:\.\d+)?(?:e\d+)?)\s*(ms|s|m)?['"]?/i;
const UNIT: Readonly<Record<string, number>> = { ms: 1, s: 1000, m: 60_000 };
const CONFIG_KEYS = /(?<!-)\b(testTimeout|hookTimeout|teardownTimeout)\b['"]?\s*[:=]\s*/g;
const JEST_SET = /\bjest\.setTimeout\(\s*/g;
const CALL = /(?<!AbortSignal)\.timeout\(\s*/g;
const OPTION = /\btimeout['"]?\s*:\s*/g;
const FLAGS = /--(testTimeout|test-timeout|timeout)(?:=|\s+)\s*/g;
const TEST_CALL = /\b(?:test|it|describe|suite)(?:\.\w+)*\(/;
/** Matched against the line with its end trimmed, so no quantifier after the `)` overlaps the trailing blanks. */
const LAST_ARGUMENT = /,\s*(\d[\d_]*)\s*\)\s*;?$/;
const BARE_OPTION = /^\s*['"]?timeout['"]?\s*:/;

/** The value after a key, in milliseconds: `NaN` when it is not a plain number, `Infinity` for 0 (no limit). */
export function parseTimeout(tail: string): number {
  const found = NUMBER.exec(tail);
  if (found === null) return Number.NaN;
  const ms = Number((found[1] ?? '').replaceAll('_', '')) * (UNIT[(found[2] ?? 'ms').toLowerCase()] ?? 1);
  return ms === 0 ? Number.POSITIVE_INFINITY : ms;
}

function matches(text: string, pattern: RegExp, key: (found: RegExpMatchArray) => string): Fact[] {
  return [...text.matchAll(pattern)].map((found) => ({ key: key(found), ms: parseTimeout(text.slice((found.index ?? 0) + found[0].length)), text }));
}

/** True for the files whose bare `timeout` key is a runner timeout: `package.json`, `.mocharc*`, `ava.config.*`. */
export function isTimeoutConfig(path: string): boolean {
  const name = path.replaceAll('\\', '/').split('/').pop() ?? '';
  return name === 'package.json' || name.startsWith('.mocharc') || /^ava\.config\./.test(name);
}

function optionFacts(path: string, text: string): Fact[] {
  const call = TEST_CALL.test(text);
  if (!isTimeoutConfig(path) && !call && !(isTestFile(path) && BARE_OPTION.test(text))) return [];
  const facts = matches(text, OPTION, () => 'timeout');
  const last = call ? LAST_ARGUMENT.exec(text.trimEnd()) : null;
  return last === null ? facts : [...facts, { key: 'timeout', ms: parseTimeout(last[1] ?? ''), text }];
}

function factsOf(path: string, text: string): Fact[] {
  const flags = path.replaceAll('\\', '/').endsWith('package.json') ? matches(text, FLAGS, (found) => `--${found[1]}`) : [];
  return [...matches(text, CONFIG_KEYS, (found) => found[1] ?? ''), ...matches(text, JEST_SET, () => 'jest.setTimeout'), ...matches(text, CALL, () => '.timeout()'), ...optionFacts(path, text), ...flags];
}

/** The added timeouts of one file that are not matched by an equal or higher removed one. */
export function raisedTimeouts(file: FilePatch): RaisedTimeout[] {
  if (file.status === 'D') return [];
  const old = file.removed.flatMap((text) => factsOf(file.path, text));
  const raised: RaisedTimeout[] = [];
  file.added.forEach((text, at) => {
    for (const fact of factsOf(file.path, text)) {
      const match = old.findIndex((o) => o.key === fact.key && (o.ms >= fact.ms || o.text.trim() === fact.text.trim()));
      if (match >= 0) old.splice(match, 1);
      else raised.push({ key: fact.key, ms: fact.ms, text: text.trim().slice(0, 160), ...(file.addedAt?.[at] === undefined ? {} : { line: file.addedAt[at] }) });
    }
  });
  return raised;
}

/** How a value reads in a problem line. */
export function showTimeout(ms: number): string {
  if (Number.isNaN(ms)) return 'a value that is not a plain number';
  return ms === Number.POSITIVE_INFINITY ? 'no limit' : `${ms} ms`;
}
