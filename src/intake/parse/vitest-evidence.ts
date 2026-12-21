/**
 * The file written by `src/intake/reporters/vitest-evidence.mjs`.
 *
 * Unlike Vitest's JSON report it has the structured `expected`, `actual`,
 * `diff` and error `code` of every failed test. The classifier reads the
 * message, so the error name and code are folded into it
 * (`TypeError: File URL path must be absolute [code: ERR_INVALID_FILE_URL_PATH]`).
 * Totals are counted from the test cases, not taken from the JSON reporter.
 */
import { assertReportSize, MAX_REPORT_CHARS, ReporterParseError } from '../types.ts';
import type { FailureRecord, ParsedReport } from '../types.ts';
import { fromAssertionText } from './diff-text.ts';
import { relativeToProject } from './paths.ts';

type Json = Record<string, unknown>;

interface EvidenceError {
  name?: string;
  message: string;
  stack?: string;
  expected?: string;
  actual?: string;
  diff?: string;
  code?: string;
}

function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined;
}

function counter(totals: Json, key: string): number {
  const value = totals[key];
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new ReporterParseError(`Vitest evidence: totals.${key} must be a non-negative integer`);
  }
  return value;
}

function readError(raw: unknown): EvidenceError {
  if (!isObject(raw)) throw new ReporterParseError('Vitest evidence: an error entry is not an object');
  const error: EvidenceError = { message: typeof raw.message === 'string' ? raw.message : '' };
  for (const key of ['name', 'stack', 'expected', 'actual', 'diff', 'code'] as const) {
    const value = optionalString(raw[key]);
    if (value !== undefined) error[key] = value;
  }
  return error;
}

function readErrors(raw: unknown): EvidenceError[] {
  return Array.isArray(raw) ? raw.map(readError) : [];
}

/** `TypeError: message [code: X]`: the name and the code, unless the message already says so. */
function describe(error: EvidenceError): string {
  const named = error.name !== undefined && !error.message.startsWith(error.name) ? `${error.name}: ${error.message}` : error.message;
  const withCode = error.code !== undefined && !named.includes(error.code) ? `${named} [code: ${error.code}]` : named;
  return withCode === '' ? '(no message)' : withCode;
}

function recordOf(file: string, title: string, errors: EvidenceError[]): FailureRecord {
  const record: FailureRecord = { file, title, message: errors.length === 0 ? '(no message)' : errors.map(describe).join('\n') };
  const stacks = errors.map((error) => error.stack).filter((stack): stack is string => stack !== undefined);
  if (stacks.length > 0) record.stack = stacks.join('\n');
  const structured = errors.find((error) => error.expected !== undefined || error.actual !== undefined);
  const { expected, actual } = structured ?? fromAssertionText(record.message);
  if (expected !== undefined) record.expected = expected;
  if (actual !== undefined) record.actual = actual;
  if (structured?.diff !== undefined) record.diff = structured.diff;
  return record;
}

function readFailure(raw: unknown, projectDir: string): FailureRecord {
  if (!isObject(raw)) throw new ReporterParseError('Vitest evidence: a failures entry is not an object');
  const file = typeof raw.file === 'string' ? relativeToProject(raw.file, projectDir) : '';
  const title = optionalString(raw.fullName) ?? '(untitled test)';
  return recordOf(file, title, readErrors(raw.errors));
}

export function parseVitestEvidence(text: string, projectDir: string, maxChars: number = MAX_REPORT_CHARS): ParsedReport {
  assertReportSize(text, maxChars, 'Vitest evidence');
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (error) {
    throw new ReporterParseError(`Vitest evidence: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!isObject(data) || !isObject(data.totals) || !Array.isArray(data.failures)) {
    throw new ReporterParseError('Vitest evidence: no "totals" object and "failures" array at the top level');
  }
  const failures = data.failures.map((entry) => readFailure(entry, projectDir));
  const unhandled = Array.isArray(data.unhandledErrors) ? data.unhandledErrors : [];
  for (const entry of unhandled) failures.push(recordOf('', '(unhandled error)', [readError(entry)]));
  const { totals } = data;
  return { total: counter(totals, 'total'), passed: counter(totals, 'passed'), failed: counter(totals, 'failed'), skipped: counter(totals, 'skipped'), failures };
}
