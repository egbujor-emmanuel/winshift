/**
 * Jest `--json` and Vitest `--reporter=json` (Vitest writes the Jest-compatible shape).
 *
 * What the real Vitest file has (test/fixtures/reporters/vitest-json-schema.json):
 * `numTotalTests`, `numPassedTests`, `numFailedTests`, `numPendingTests`,
 * `testResults[].name` (absolute path) and `assertionResults[]` with
 * `fullName`, `status` and `failureMessages` (a string each: the message
 * followed by the stack frames). There is no structured expected/actual
 * and no per-failure file, so `file` is the suite's `name`, and expected/actual are
 * read from the message text (`diff-text.ts`) when it has them.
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

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

function titleOf(assertion: Json): string {
  if (typeof assertion.fullName === 'string' && assertion.fullName !== '') return assertion.fullName;
  const title = typeof assertion.title === 'string' ? assertion.title : '(untitled test)';
  return [...strings(assertion.ancestorTitles), title].join(' ');
}

function recordOf(file: string, title: string, rawMessages: string[]): FailureRecord {
  const joined = stripAnsi(rawMessages.join('\n'));
  const { message, stack } = splitMessageAndStack(joined);
  const record: FailureRecord = { file, title, message: message === '' ? '(no message)' : message };
  if (stack !== undefined) record.stack = stack;
  const { expected, actual } = fromAssertionText(message);
  if (expected !== undefined) record.expected = expected;
  if (actual !== undefined) record.actual = actual;
  return record;
}

interface Counts {
  total: number;
  passed: number;
  failed: number;
  skipped: number;
}

function countAssertion(status: unknown, counts: Counts): void {
  counts.total++;
  if (status === 'passed') counts.passed++;
  else if (status === 'failed') counts.failed++;
  else counts.skipped++;
}

function readSuite(suite: unknown, projectDir: string, failures: FailureRecord[], counts: Counts): void {
  if (!isObject(suite)) throw new ReporterParseError('Jest/Vitest JSON: a testResults entry is not an object');
  const file = typeof suite.name === 'string' ? relativeToProject(suite.name, projectDir) : '';
  const assertions = Array.isArray(suite.assertionResults) ? suite.assertionResults : [];
  for (const assertion of assertions) {
    if (!isObject(assertion)) continue;
    countAssertion(assertion.status, counts);
    if (assertion.status === 'failed') failures.push(recordOf(file, titleOf(assertion), strings(assertion.failureMessages)));
  }
  // A suite that failed to load has no assertions, only a message: report it as one failure.
  if (assertions.length === 0 && suite.status === 'failed') {
    const message = typeof suite.message === 'string' && suite.message !== '' ? suite.message : 'test suite failed to run';
    failures.push(recordOf(file, '(test suite failed to run)', [message]));
  }
}

export function parseJestJson(text: string, projectDir: string, maxChars: number = MAX_REPORT_CHARS): ParsedReport {
  assertReportSize(text, maxChars, 'Jest/Vitest JSON');
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (error) {
    throw new ReporterParseError(`Jest/Vitest JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!isObject(data) || !Array.isArray(data.testResults)) {
    throw new ReporterParseError('Jest/Vitest JSON: no "testResults" array at the top level');
  }
  const failures: FailureRecord[] = [];
  const counted: Counts = { total: 0, passed: 0, failed: 0, skipped: 0 };
  for (const suite of data.testResults) readSuite(suite, projectDir, failures, counted);
  // Vitest's file has trimmed passes in some captures, so its own totals win; counting assertions is the fallback.
  const skipped = (count(data.numPendingTests) ?? 0) + (count(data.numTodoTests) ?? 0);
  return {
    total: count(data.numTotalTests) ?? counted.total,
    passed: count(data.numPassedTests) ?? counted.passed,
    failed: count(data.numFailedTests) ?? counted.failed,
    skipped: data.numPendingTests === undefined && data.numTodoTests === undefined ? counted.skipped : skipped,
    failures,
  };
}
