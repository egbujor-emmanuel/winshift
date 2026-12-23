/**
 * The `sonar` check of the Inspector: the SonarQube Cloud analysis of the fix head must exist and its quality gate must
 * be `OK`. The witness push of the fix head started the analysis (the `sonar` job of the workflow). A failed gate goes
 * back to Tirion as problems: each failed condition and one line per new issue. Nothing here needs a token.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { RunLog } from '../log/events.ts';
import type { SonarClient, SonarResult } from '../sonar/client.ts';
import type { GateCondition, SonarIssue } from '../sonar/parse.ts';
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

async function runCheck(request: SonarRequest, sonar: SonarInspect): Promise<SonarOutcome> {
  const { projectKey } = sonar.project;
  const at = `main at ${request.headSha.slice(0, 7)}`;
  const url = sonar.client.projectUrl(projectKey);
  const failed = (detail: string) => outcome(url, 'failed', detail);
  const branch = await sonar.mainBranch();
  if (!branch.ok) return failed(`could not read the main branch of ${projectKey}: ${branch.kind}: ${branch.detail}`);
  const wait = { stopAt: sonar.stopAt, ...(sonar.deadlineMs === undefined ? {} : { deadlineMs: sonar.deadlineMs }), ...(sonar.intervalMs === undefined ? {} : { intervalMs: sonar.intervalMs }) };
  const analysis = await sonar.client.analysisFor(projectKey, request.headSha, wait);
  if (!analysis.ok) {
    if (analysis.kind === 'timeout') return failed(`${analysis.detail}; the fork may have no SONAR_TOKEN secret, or the scan failed`);
    return failed(`could not read the SonarQube analysis of ${request.headSha.slice(0, 7)} on main: ${analysis.kind}: ${analysis.detail}`);
  }
  const gate = await sonar.client.gate(projectKey, sonar.stopAt);
  if (!gate.ok) return failed(`could not read the quality gate on ${at}: ${gate.kind}: ${gate.detail}`);
  const found = await sonar.client.newIssues(projectKey, sonar.stopAt);
  const issues = found.ok ? found.value : { total: 0, issues: [] };
  await mkdir(request.runDir, { recursive: true });
  const file = join(request.runDir, 'sonar.json');
  await writeFile(file, JSON.stringify({ analysis: analysis.value, gate: gate.value, issues: found.ok ? found.value : { error: `${found.kind}: ${found.detail}` } }, null, 2));
  sonar.log?.event('sonar.gate', { repo: sonar.repo, clusterId: request.clusterId, revision: request.headSha, status: gate.value.status, ...(found.ok ? { newIssues: found.value.total } : {}) });
  const count = found.ok ? plural(issues.total) : 'new issues unknown';
  if (gate.value.status === 'OK') return outcome(url, 'passed', `quality gate OK on ${at}, ${count}`, [], [file]);
  return outcome(url, 'failed', `quality gate ${gate.value.status} on ${at}, ${count}`, problemsOf(gate.value.conditions, issues.issues, issues.total), [file]);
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
