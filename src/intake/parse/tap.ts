/**
 * TAP version 13 with YAML diagnostic blocks: `node --test --test-reporter=tap` and `ava --tap`.
 *
 * What the real output has (see test/fixtures/reporters/ava-trash-cli.tap and
 * the Node 24 reporter): Node gives `location`, `error`, `expected`, `actual`
 * and `stack`, and nests subtests with four-space indents after a
 * `# Subtest: name` comment. AVA gives `name`, `assertion`, `message`,
 * `details` and `at`, and no file name and no `expected`/`actual` for
 * `t.false()`; its equality assertions put a `Difference` text under `details`,
 * which is read when present. A TAP test line carries no file, so a record
 * without a `location` has `file: ''`.
 */
import { assertReportSize, MAX_REPORT_CHARS, ReporterParseError } from '../types.ts';
import type { FailureRecord, ParsedReport } from '../types.ts';
import { stripAnsi } from './ansi.ts';
import { fromDiffLines } from './diff-text.ts';
import { relativeToProject, stripLineColumn } from './paths.ts';
import { parseYamlBlock, yamlText } from './yaml-lite.ts';
import type { YamlMap, YamlValue } from './yaml-lite.ts';

interface TestLine {
  ok: boolean;
  title: string;
  directive: 'skip' | 'todo' | undefined;
}

function indentOf(line: string): number {
  let n = 0;
  while (n < line.length && line[n] === ' ') n++;
  return n;
}

function directiveOf(title: string): { title: string; directive: 'skip' | 'todo' | undefined } {
  const at = title.lastIndexOf(' # ');
  if (at === -1) return { title, directive: undefined };
  const word = title.slice(at + 3).trim().toUpperCase();
  if (word.startsWith('SKIP')) return { title: title.slice(0, at), directive: 'skip' };
  if (word.startsWith('TODO')) return { title: title.slice(0, at), directive: 'todo' };
  return { title, directive: undefined };
}

/** `ok 3 - title # SKIP` / `not ok 2 title`, or undefined when the line is not a test line. */
function parseTestLine(trimmed: string): TestLine | undefined {
  const ok = trimmed.startsWith('ok ') || trimmed === 'ok';
  const notOk = trimmed.startsWith('not ok ') || trimmed === 'not ok';
  if (!ok && !notOk) return undefined;
  let rest = trimmed.slice(ok ? 2 : 6).trimStart();
  let digits = 0;
  while (digits < rest.length && rest.charCodeAt(digits) >= 0x30 && rest.charCodeAt(digits) <= 0x39) digits++;
  rest = rest.slice(digits).trimStart();
  if (rest.startsWith('- ')) rest = rest.slice(2);
  return { ok, ...directiveOf(rest.trim()) };
}

function asText(value: YamlValue | undefined): string | undefined {
  const text = yamlText(value);
  return text === undefined || text === '' ? undefined : text;
}

function detailsDiff(details: YamlValue | undefined): { expected?: string; actual?: string } {
  if (details === undefined || typeof details === 'string') return {};
  for (const [key, value] of Object.entries(details)) {
    if (key.startsWith('Difference') && typeof value === 'string') return fromDiffLines(value);
  }
  return {};
}

function messageOf(diag: YamlMap, title: string): string {
  const error = asText(diag.error);
  if (error !== undefined) return error;
  const parts: string[] = [];
  const name = asText(diag.name);
  const assertion = asText(diag.assertion);
  if (name !== undefined && assertion !== undefined) parts.push(`${name}: ${assertion}`);
  else if (name !== undefined || assertion !== undefined) parts.push(name ?? assertion ?? '');
  for (const text of [asText(diag.message), asText(diag.details)]) if (text !== undefined) parts.push(text);
  return parts.length > 0 ? parts.join('\n') : `Test failed: ${title}`;
}

function buildRecord(title: string, diag: YamlMap, projectDir: string): FailureRecord {
  const location = asText(diag.location);
  const record: FailureRecord = {
    file: location === undefined ? '' : relativeToProject(stripLineColumn(location), projectDir),
    title,
    message: messageOf(diag, title),
  };
  const stack = asText(diag.stack) ?? asText(diag.at);
  if (stack !== undefined) record.stack = stack;
  const fromDetails = detailsDiff(diag.details);
  const expected = asText(diag.expected) ?? fromDetails.expected;
  const actual = asText(diag.actual) ?? fromDetails.actual;
  if (expected !== undefined) record.expected = expected;
  if (actual !== undefined) record.actual = actual;
  return record;
}

/** Lines of the `---` ... `...` block after the test line at `from`, and the index after it. */
function readDiagnostics(lines: string[], from: number, testIndent: number): { block: string[]; next: number } {
  if (from >= lines.length || lines[from].trim() !== '---' || indentOf(lines[from]) <= testIndent) {
    return { block: [], next: from };
  }
  const block: string[] = [];
  let i = from + 1;
  while (i < lines.length && lines[i].trim() !== '...') block.push(lines[i++]);
  return { block, next: i + 1 };
}

interface Summary {
  [key: string]: number;
}

function readSummary(trimmed: string, summary: Summary): void {
  const body = trimmed.slice(2).trim();
  const space = body.indexOf(' ');
  if (space === -1) return;
  const value = Number(body.slice(space + 1));
  if (Number.isInteger(value) && value >= 0) summary[body.slice(0, space)] = value;
}

interface Tally {
  total: number;
  passed: number;
  failed: number;
  skipped: number;
}

function tallyLine(test: TestLine, tally: Tally, isParent: boolean): void {
  if (isParent) return;
  tally.total++;
  if (test.directive !== undefined) tally.skipped++;
  else if (test.ok) tally.passed++;
  else tally.failed++;
}

export function parseTap(text: string, projectDir: string, maxChars: number = MAX_REPORT_CHARS): ParsedReport {
  assertReportSize(text, maxChars, 'TAP');
  const lines = stripAnsi(text).split('\n').map((line) => (line.endsWith('\r') ? line.slice(0, -1) : line));
  const failures: FailureRecord[] = [];
  const summary: Summary = {};
  const tally: Tally = { total: 0, passed: 0, failed: 0, skipped: 0 };
  const suites: { indent: number; name: string }[] = [];
  let sawTap = false;
  let cursor = 0;
  while (cursor < lines.length) {
    const i = cursor;
    cursor = i + 1;
    const line = lines[i];
    const indent = indentOf(line);
    const trimmed = line.trim();
    if (trimmed.startsWith('TAP version')) sawTap = true;
    else if (trimmed.startsWith('# Subtest:')) {
      while (suites.length > 0 && suites[suites.length - 1].indent >= indent) suites.pop();
      suites.push({ indent, name: trimmed.slice('# Subtest:'.length).trim() });
    } else if (indent === 0 && trimmed.startsWith('# ')) readSummary(trimmed, summary);
    else {
      const test = parseTestLine(trimmed);
      if (test === undefined) continue;
      sawTap = true;
      const { block, next } = readDiagnostics(lines, i + 1, indent);
      cursor = next;
      const diag = parseYamlBlock(block);
      // A suite that "failed" only because a subtest did is not a failure of its own.
      const isParent = diag.failureType === 'subtestsFailed';
      tallyLine(test, tally, isParent);
      if (test.ok || test.directive !== undefined || isParent) continue;
      const path = [...suites.filter((suite) => suite.indent < indent).map((suite) => suite.name), test.title];
      failures.push(buildRecord(path.join(' > '), diag, projectDir));
    }
  }
  if (!sawTap) throw new ReporterParseError('not TAP output: no "TAP version" header and no test lines');
  return totals(summary, tally, failures);
}

/** The reporter's own `# tests/pass/fail` summary when it printed one, else the lines counted. */
function totals(summary: Summary, tally: Tally, failures: FailureRecord[]): ParsedReport {
  const has = summary.tests !== undefined;
  return {
    total: has ? summary.tests : tally.total,
    passed: has ? (summary.pass ?? tally.passed) : tally.passed,
    failed: has ? (summary.fail ?? tally.failed) : tally.failed,
    skipped: has ? (summary.skipped ?? summary.skip ?? 0) + (summary.todo ?? 0) : tally.skipped,
    failures,
  };
}
