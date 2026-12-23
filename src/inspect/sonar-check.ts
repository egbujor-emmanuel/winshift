/**
 * The `sonar` check of the Inspector: the SonarQube Cloud analysis of the fix head must exist and its quality gate must
 * be `OK`. The witness push of the fix head started the analysis (the `sonar` job of the workflow). A failed gate goes
 * back to Tirion as problems: each failed condition and one line per new issue. Nothing here needs a token. When SonarQube
 * computes no gate (`NONE`, no new-code period) every open issue comes back as "new"; then only the issues dated after the
 * patient commit count.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { RunLog } from '../log/events.ts';
import type { SonarClient, SonarResult } from '../sonar/client.ts';
import type { GateCondition, SonarAnalysis, SonarGate, SonarIssue, SonarIssues } from '../sonar/parse.ts';
import type { SonarProject } from '../sonar/project.ts';
import type { CheckResult } from './inspector.ts';

const MAX_ISSUES = 50;
const MAX_MESSAGE = 300;
const OPERATORS: Record<string, string> = { GT: '>', LT: '<', EQ: '=', NE: '!=' };

/** What the Inspector knows about the patient's SonarQube project. */
export interface SonarInspect {
  repo: string;
  project: SonarProject;
  client: SonarClient;
  /** The main branch's name, asked once per patient (the same answer the witness job was rendered with). */
  mainBranch: () => Promise<SonarResult<string>>;
  /** The night's stop time (epoch ms): no wait goes past it. */
  stopAt: number;
  log?: RunLog;
  deadlineMs?: number;
  intervalMs?: number;
}

export interface SonarSummary {
  status: 'passed' | 'failed' | 'skipped';
  url?: string;
}

export interface SonarOutcome {
  check: CheckResult;
  summary: SonarSummary;
}

export interface SonarRequest {
  sonar: SonarInspect | undefined;
  clusterId: string;
  headSha: string;
  runDir: string;
  /** Did `linux-witness` pass? The check runs only then. */
  linuxPassed: boolean;
  /** The patient commit. */
  baseSha?: string;
  /** The committer date of the patient commit (ISO). Needed when SonarQube computes no gate, to tell old issues from new ones. */
  baseCommittedAt?: string;
  /** Why the date of the patient commit could not be read; the check then fails with it. */
  baseDateError?: string;
}

function skipped(detail: string): SonarOutcome {
  return { check: { name: 'sonar', status: 'skipped', detail, problems: [], evidence: [] }, summary: { status: 'skipped' } };
}

function outcome(url: string, status: 'passed' | 'failed', detail: string, problems: string[] = [], evidence: string[] = []): SonarOutcome {
  return { check: { name: 'sonar', status, detail, problems, evidence }, summary: { status, url } };
}

/** `new_reliability_rating 3 > 1`: the metric, what it is, and the limit it broke. */
export function conditionLine(condition: GateCondition): string {
  const operator = OPERATORS[condition.comparator ?? ''] ?? 'vs';
  return `${condition.metric} ${condition.actual ?? '?'} ${operator} ${condition.threshold ?? '?'}`;
}

export function issueLine(issue: SonarIssue): string {
  const where = issue.line === undefined ? issue.path : `${issue.path}:${issue.line}`;
  const message = issue.message.replace(/\s+/g, ' ').trim().slice(0, MAX_MESSAGE);
  return `${issue.rule} ${issue.severity} ${where} ${message}`;
}

function problemsOf(conditions: readonly GateCondition[], issues: readonly SonarIssue[], total: number): string[] {
  const lines = conditions.filter((condition) => condition.status === 'ERROR').map(conditionLine);
  lines.push(...issues.slice(0, MAX_ISSUES).map(issueLine));
  const hidden = Math.max(total, issues.length) - Math.min(issues.length, MAX_ISSUES);
  if (hidden > 0) lines.push(`...and ${hidden} more new issues on SonarQube`);
  return lines;
}

function plural(count: number): string {
  return `${count} new issue${count === 1 ? '' : 's'}`;
}

interface Read {
  analysis: SonarAnalysis;
  gate: SonarGate;
  found: SonarResult<SonarIssues>;
}

/** What SonarQube says about the fix head, or the failed outcome when it cannot be read. */
async function readSonar(request: SonarRequest, sonar: SonarInspect, failed: (detail: string) => SonarOutcome): Promise<Read | SonarOutcome> {
  const { projectKey } = sonar.project;
  const branch = await sonar.mainBranch();
  if (!branch.ok) return failed(`could not read the main branch of ${projectKey}: ${branch.kind}: ${branch.detail}`);
  const wait = { stopAt: sonar.stopAt, ...(sonar.deadlineMs === undefined ? {} : { deadlineMs: sonar.deadlineMs }), ...(sonar.intervalMs === undefined ? {} : { intervalMs: sonar.intervalMs }) };
  const analysis = await sonar.client.analysisFor(projectKey, request.headSha, wait);
  if (!analysis.ok) {
    if (analysis.kind === 'timeout') return failed(`${analysis.detail}; the fork may have no SONAR_TOKEN secret, or the scan failed`);
    return failed(`could not read the SonarQube analysis of ${request.headSha.slice(0, 7)} on main: ${analysis.kind}: ${analysis.detail}`);
  }
  const gate = await sonar.client.gate(projectKey, sonar.stopAt);
  if (!gate.ok) return failed(`could not read the quality gate on main at ${request.headSha.slice(0, 7)}: ${gate.kind}: ${gate.detail}`);
  return { analysis: analysis.value, gate: gate.value, found: await sonar.client.newIssues(projectKey, sonar.stopAt) };
}

/** SonarQube dates look like `2026-02-02T05:21:10+0000`; the offset gets its colon. `NaN` when it is no date. */
function timeOf(text: string): number {
  return Date.parse(text.replace(/([+-]\d{2})(\d{2})$/, '$1:$2'));
}

/** The issues SonarQube returned, split by the patient commit's date: an issue without a readable date counts as new. */
export interface DatedIssues {
  counted: SonarIssue[];
  older: SonarIssue[];
}

function splitByDate(issues: readonly SonarIssue[], baseTime: number): DatedIssues {
  const split: DatedIssues = { counted: [], older: [] };
  for (const issue of issues) {
    const created = issue.creationDate === undefined ? Number.NaN : timeOf(issue.creationDate);
    (created <= baseTime ? split.older : split.counted).push(issue);
  }
  return split;
}

/** Without a gate and a new-code period every open issue is returned as new: count those dated after the patient commit. A string is the reason it cannot be done. */
function countAfterBase(request: SonarRequest, found: SonarResult<SonarIssues>): DatedIssues | string {
  if (!found.ok) return `could not read the issues: ${found.kind}: ${found.detail}`;
  const baseTime = request.baseCommittedAt === undefined ? Number.NaN : timeOf(request.baseCommittedAt);
  if (Number.isNaN(baseTime)) return 'the date of the patient commit is not known';
  return splitByDate(found.value.issues, baseTime);
}

const where = (issue: SonarIssue): string => `${issue.rule} ${issue.line === undefined ? issue.path : `${issue.path}:${issue.line}`}`;

async function record(request: SonarRequest, read: Read, split: DatedIssues | undefined): Promise<string> {
  await mkdir(request.runDir, { recursive: true });
  const file = join(request.runDir, 'sonar.json');
  const { found } = read;
  const base = { ...(request.baseSha === undefined ? {} : { baseSha: request.baseSha }), ...(request.baseCommittedAt === undefined ? {} : { baseCommittedAt: request.baseCommittedAt }) };
  const dated = split === undefined ? {} : { counted: split.counted.map(where), notCounted: split.older.map(where) };
  await writeFile(file, JSON.stringify({ analysis: read.analysis, gate: read.gate, issues: found.ok ? found.value : { error: `${found.kind}: ${found.detail}` }, ...base, ...dated }, null, 2));
  return file;
}

function noGateDetail(request: SonarRequest, sonar: SonarInspect): string {
  return `no quality gate on main at ${request.headSha.slice(0, 7)} (SonarQube has no new-code period for ${sonar.project.projectKey})`;
}

function noPeriodOutcome(request: SonarRequest, sonar: SonarInspect, split: DatedIssues, file: string): SonarOutcome {
  const url = sonar.client.projectUrl(sonar.project.projectKey);
  const base = (request.baseSha ?? '').slice(0, 7);
  const head = noGateDetail(request, sonar);
  if (split.counted.length === 0) return outcome(url, 'passed', `${head}; 0 issues dated after the patient commit ${base}, ${split.older.length} older issues not counted`, [], [file]);
  return outcome(url, 'failed', `${head}; ${split.counted.length} issues dated after the patient commit ${base}`, problemsOf([], split.counted, split.counted.length), [file]);
}

async function runCheck(request: SonarRequest, sonar: SonarInspect): Promise<SonarOutcome> {
  const { projectKey } = sonar.project;
  const at = `main at ${request.headSha.slice(0, 7)}`;
  const url = sonar.client.projectUrl(projectKey);
  const failed = (detail: string) => outcome(url, 'failed', detail);
  if (request.baseDateError !== undefined) return failed(`could not read the date of the patient commit ${(request.baseSha ?? '').slice(0, 7)}: ${request.baseDateError}`);
  const read = await readSonar(request, sonar, failed);
  if ('check' in read) return read;
  const { gate, found } = read;
  const noPeriod = gate.status === 'NONE' && !gate.hasNewCodePeriod;
  const split = noPeriod ? countAfterBase(request, found) : undefined;
  if (typeof split === 'string') return failed(`${noGateDetail(request, sonar)}; ${split}`);
  const file = await record(request, read, split);
  const counts = split === undefined ? (found.ok ? { newIssues: found.value.total } : {}) : { newIssues: split.counted.length, olderIssues: split.older.length };
  sonar.log?.event('sonar.gate', { repo: sonar.repo, clusterId: request.clusterId, revision: request.headSha, status: gate.status, ...counts });
  if (split !== undefined) return noPeriodOutcome(request, sonar, split, file);
  const issues = found.ok ? found.value : { total: 0, issues: [] };
  const count = found.ok ? plural(issues.total) : 'new issues unknown';
  if (gate.status === 'OK') return outcome(url, 'passed', `quality gate OK on ${at}, ${count}`, [], [file]);
  return outcome(url, 'failed', `quality gate ${gate.status} on ${at}, ${count}`, problemsOf(gate.conditions, issues.issues, issues.total), [file]);
}

/** The `sonar` check and the gate summary. Never throws: a crash is a failed check. */
export async function sonarStep(request: SonarRequest): Promise<SonarOutcome> {
  const { sonar } = request;
  if (sonar === undefined) return skipped('no SonarQube project configured');
  if (!request.linuxPassed) return skipped('not run: an earlier check failed');
  try {
    return await runCheck(request, sonar);
  } catch (error) {
    return outcome(sonar.client.projectUrl(sonar.project.projectKey), 'failed', `the check crashed: ${error instanceof Error ? error.message : String(error)}`);
  }
}
