/**
 * Mocha's `json` reporter (`--reporter json --reporter-option output=<file>`).
 *
 * What the real file has (test/fixtures/reporters/mocha-sample.json, Mocha 11.8.2
 * on Windows): `stats` (`tests`, `passes`, `failures`, `pending`), the arrays
 * `tests`, `passes`, `failures` and `pending`, and per failure `title`,
 * `fullTitle`, `file` (absolute, backslashes) and `err` with `message`, `stack`
 * (which starts with the message) and, for assertion errors, `expected` and
 * `actual` as strings. `failures` is the source of truth for the failing tests.
 */
import { assertReportSize, MAX_REPORT_CHARS, ReporterParseError } from '../types.ts';
import type { FailureRecord, ParsedReport } from '../types.ts';
import { stripAnsi } from './ansi.ts';
import { fromAssertionText, splitMessageAndStack } from './diff-text.ts';
import { relativeToProject } from './paths.ts';

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function count(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : undefined;
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined;
}

function titleOf(test: Json): string {
  return text(test.fullTitle) ?? text(test.title) ?? '(untitled test)';
}

/** Message and stack frames of `err`; the stack Mocha prints starts with the message, so it is split off. */
function messageAndStack(err: Json): { message: string; stack?: string } {
  const split = splitMessageAndStack(stripAnsi(text(err.stack) ?? ''));
  const message = text(err.message) === undefined ? split.message : stripAnsi(text(err.message) as string);
  const result: { message: string; stack?: string } = { message: message === '' ? '(no message)' : message };
  if (split.stack !== undefined) result.stack = split.stack;
  return result;
}

function recordOf(test: Json, projectDir: string): FailureRecord {
  const err = isObject(test.err) ? test.err : {};
  const record: FailureRecord = {
    file: typeof test.file === 'string' ? relativeToProject(test.file, projectDir) : '',
    title: titleOf(test),
    ...messageAndStack(err),
  };
  // Assertion libraries put the compared values on the error; fall back to the message text when they did not.
  const fromText = fromAssertionText(record.message);
  const expected = typeof err.expected === 'string' ? err.expected : fromText.expected;
  const actual = typeof err.actual === 'string' ? err.actual : fromText.actual;
  if (expected !== undefined) record.expected = expected;
  if (actual !== undefined) record.actual = actual;
  return record;
}

function length(value: unknown): number {
  return Array.isArray(value) ? value.length : 0;
}

export function parseMochaJson(source: string, projectDir: string, maxChars: number = MAX_REPORT_CHARS): ParsedReport {
  assertReportSize(source, maxChars, 'Mocha JSON');
  let data: unknown;
  try {
    data = JSON.parse(source);
  } catch (error) {
    throw new ReporterParseError(`Mocha JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!isObject(data) || !Array.isArray(data.failures)) {
    throw new ReporterParseError('Mocha JSON: no "failures" array at the top level');
  }
  const stats = isObject(data.stats) ? data.stats : {};
  const failures: FailureRecord[] = [];
  for (const test of data.failures) {
    if (!isObject(test)) throw new ReporterParseError('Mocha JSON: a "failures" entry is not an object');
    failures.push(recordOf(test, projectDir));
  }
  return {
    total: count(stats.tests) ?? length(data.tests),
    passed: count(stats.passes) ?? length(data.passes),
    failed: count(stats.failures) ?? failures.length,
    skipped: count(stats.pending) ?? length(data.pending),
    failures,
  };
}
