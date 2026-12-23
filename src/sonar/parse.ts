/** Typed readings of the three SonarQube Web API answers WinShift uses. The answer is data: anything unexpected is skipped or refused, never trusted. */
import { SONAR_BRANCH } from './project.ts';

export interface SonarAnalysis {
  key: string;
  date: string;
  revision: string;
  projectVersion?: string;
}

export interface GateCondition {
  metric: string;
  /** What the metric measures now. */
  actual?: string;
  /** The limit of the gate. */
  threshold?: string;
  /** `GT` (fails above the limit) or `LT` (fails below it). */
  comparator?: string;
  status: string;
}

export interface SonarGate {
  /** `OK`, `ERROR`, `WARN` or `NONE`. */
  status: string;
  conditions: GateCondition[];
  /** Does SonarQube compute a new-code period for the project? Without one it computes no gate (`NONE`) and `inNewCodePeriod` filters nothing. */
  hasNewCodePeriod: boolean;
}

export interface SonarIssue {
  rule: string;
  severity: string;
  type: string;
  /** The component reduced to its path inside the project. */
  path: string;
  line?: number;
  message: string;
  /** When SonarQube dated the issue (by SCM blame), as it sends it, e.g. `2026-02-02T05:21:10+0000`. */
  creationDate?: string;
}

export interface SonarIssues {
  total: number;
  issues: SonarIssue[];
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

/** The analysis of `revision` in a `project_analyses/search` answer, or `undefined` when it is not listed (yet). */
export function pickAnalysis(value: unknown, revision: string): SonarAnalysis | undefined {
  const list = isObject(value) && Array.isArray(value.analyses) ? value.analyses : [];
  for (const item of list) {
    if (!isObject(item) || item.revision !== revision || typeof item.key !== 'string') continue;
    const projectVersion = optionalString(item.projectVersion);
    return { key: item.key, date: optionalString(item.date) ?? '', revision, ...(projectVersion === undefined ? {} : { projectVersion }) };
  }
  return undefined;
}

/** The name of the branch with `isMain: true` in a `project_branches/list` answer, if it has one and the name is valid. */
export function pickMainBranch(value: unknown): string | undefined {
  const list = isObject(value) && Array.isArray(value.branches) ? value.branches : [];
  for (const item of list) {
    if (!isObject(item) || item.isMain !== true) continue;
    return typeof item.name === 'string' && SONAR_BRANCH.test(item.name) ? item.name : undefined;
  }
  return undefined;
}

function conditionOf(item: unknown): GateCondition | undefined {
  if (!isObject(item) || typeof item.metricKey !== 'string' || typeof item.status !== 'string') return undefined;
  const actual = optionalString(item.actualValue);
  const threshold = optionalString(item.errorThreshold);
  const comparator = optionalString(item.comparator);
  return { metric: item.metricKey, status: item.status, ...(actual === undefined ? {} : { actual }), ...(threshold === undefined ? {} : { threshold }), ...(comparator === undefined ? {} : { comparator }) };
}

/** A `qualitygates/project_status` answer; `undefined` when it has no status. */
export function parseGate(value: unknown): SonarGate | undefined {
  const status = isObject(value) && isObject(value.projectStatus) ? value.projectStatus : undefined;
  if (status === undefined || typeof status.status !== 'string') return undefined;
  const list = Array.isArray(status.conditions) ? status.conditions : [];
  const conditions = list.map(conditionOf).filter((condition): condition is GateCondition => condition !== undefined);
  return { status: status.status, conditions, hasNewCodePeriod: hasPeriod(status) };
}

/** `periods` (a non-empty list) or the older `period` (a non-empty object) is present. */
function hasPeriod(status: Record<string, unknown>): boolean {
  if (Array.isArray(status.periods) && status.periods.length > 0) return true;
  return isObject(status.period) && Object.keys(status.period).length > 0;
}

/** `<projectKey>:<path>` to `<path>`; a component of another shape loses what precedes its first colon. */
export function pathOf(component: string, projectKey: string): string {
  const prefix = `${projectKey}:`;
  if (component.startsWith(prefix)) return component.slice(prefix.length);
  const colon = component.indexOf(':');
  return colon < 0 ? component : component.slice(colon + 1);
}

function issueOf(item: unknown, projectKey: string): SonarIssue | undefined {
  if (!isObject(item) || typeof item.rule !== 'string' || typeof item.message !== 'string') return undefined;
  const component = typeof item.component === 'string' ? pathOf(item.component, projectKey) : '';
  const line = typeof item.line === 'number' && Number.isSafeInteger(item.line) ? item.line : undefined;
  const creationDate = optionalString(item.creationDate);
  return { rule: item.rule, severity: optionalString(item.severity) ?? 'UNKNOWN', type: optionalString(item.type) ?? 'UNKNOWN', path: component, message: item.message, ...(line === undefined ? {} : { line }), ...(creationDate === undefined ? {} : { creationDate }) };
}

/** An `issues/search` answer; `undefined` when it is not an object with an `issues` list. */
export function parseIssues(value: unknown, projectKey: string): SonarIssues | undefined {
  if (!isObject(value) || !Array.isArray(value.issues)) return undefined;
  const issues = value.issues.map((item) => issueOf(item, projectKey)).filter((issue): issue is SonarIssue => issue !== undefined);
  const total = isObject(value.paging) && typeof value.paging.total === 'number' ? value.paging.total : issues.length;
  return { total: Math.max(total, issues.length), issues };
}
