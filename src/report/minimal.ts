/**
 * A minimal `report.json`, built only from `events.jsonl` so it can be rebuilt at any time. (The full report, with
 * Markdown and HTML, comes later.) The last event of a kind wins when a resumed night repeats it; a torn line is skipped.
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { errorCode, writeJsonAtomic } from '../durable/atomic-file.ts';
import { redactDeep } from '../util/redact.ts';
import { buildWatch } from './watch.ts';
import type { WatchReport } from './watch.ts';

type Event = Record<string, unknown> & { kind: string };

export interface ClusterEntry {
  clusterId: string;
  cls?: unknown;
  status: unknown;
  detail?: unknown;
  rounds?: unknown;
  branch?: unknown;
  headSha?: unknown;
  sessionId?: unknown;
  rateLimitRetries?: unknown;
  cutOffSessions?: unknown;
  costMicros: number;
  checks?: unknown;
  /** The SonarQube gate of the last inspection: `{ status, url?, detail? }`. */
  sonar?: unknown;
  evidence?: unknown;
  tests?: unknown;
}

export interface PullRequestEntry {
  clusterId: string;
  url: string;
  number: unknown;
}

export interface PatientEntry {
  repo: string;
  sha?: unknown;
  intake?: Record<string, unknown>;
  flaky?: Record<string, unknown>;
  witness?: Record<string, unknown>;
  clusters: ClusterEntry[];
  pullRequests: PullRequestEntry[];
  failedSteps: Array<{ step: unknown; error: unknown }>;
}

export interface MinimalReport {
  date: string;
  eventCount: number;
  patients: PatientEntry[];
  tirionCostMicros: number;
  /** The watch rounds, present when the night had a watch phase. */
  watch?: WatchReport;
  timeline: Array<Record<string, unknown>>;
}

const TIMELINE_KINDS = new Set(['night.start', 'night.end', 'patient.start', 'resume.night', 'quota.sleep', 'step.failed', 'lock.takeover', 'pr.opened', 'patient.skipped', 'watch.round', 'night.stop_requested', 'pr.rechecked', 'pr.conflict']);

export async function readEvents(file: string): Promise<Event[]> {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (error) {
    if (errorCode(error) === 'ENOENT') throw new Error(`no events file at ${file}: nothing to report`);
    throw error;
  }
  const events: Event[] = [];
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue;
    try {
      const parsed = JSON.parse(line) as Event;
      if (typeof parsed === 'object' && parsed !== null && typeof parsed.kind === 'string') events.push(parsed);
    } catch {
      // a torn last line left by a kill
    }
  }
  return events;
}

function pick(event: Event, names: string[]): Record<string, unknown> {
  return Object.fromEntries(names.filter((name) => event[name] !== undefined).map((name) => [name, event[name]]));
}

function patientOf(patients: Map<string, PatientEntry>, repo: string): PatientEntry {
  let entry = patients.get(repo);
  if (entry === undefined) {
    entry = { repo, clusters: [], pullRequests: [], failedSteps: [] };
    patients.set(repo, entry);
  }
  return entry;
}

function apply(entry: PatientEntry, event: Event): void {
  switch (event.kind) {
    case 'prepare.done': entry.sha = event.sha; break;
    case 'intake.done': entry.intake = pick(event, ['status', 'total', 'passed', 'failed', 'skipped', 'detail']); break;
    case 'flaky.done': entry.flaky = pick(event, ['failures', 'deterministic', 'flaky', 'flakyTests']); break;
    case 'witness.done': entry.witness = pick(event, ['runId', 'conclusion', 'branch', 'linuxStatus', 'windowsOnly', 'failsEverywhere', 'notRunOnLinux']); break;
    case 'step.failed': entry.failedSteps.push({ step: event.step, error: event.error }); break;
    case 'cluster.result': {
      const cluster: ClusterEntry = { clusterId: String(event.clusterId), status: event.status, costMicros: typeof event.costMicros === 'number' ? event.costMicros : 0, ...pick(event, ['cls', 'detail', 'rounds', 'branch', 'headSha', 'sessionId', 'rateLimitRetries', 'cutOffSessions', 'checks', 'sonar', 'evidence', 'tests']) };
      entry.clusters = [...entry.clusters.filter((item) => item.clusterId !== cluster.clusterId), cluster];
      break;
    }
    case 'pr.opened':
      if (typeof event.url === 'string') entry.pullRequests = [...entry.pullRequests.filter((pr) => pr.clusterId !== String(event.clusterId)), { clusterId: String(event.clusterId), url: event.url, number: event.number }];
      break;
    default:
  }
}

export function buildMinimalReport(date: string, events: readonly Event[]): MinimalReport {
  const patients = new Map<string, PatientEntry>();
  for (const event of events) {
    if (typeof event.repo === 'string') apply(patientOf(patients, event.repo), event);
  }
  const list = [...patients.values()];
  const timeline = events.filter((event) => TIMELINE_KINDS.has(event.kind)).map((event) => {
    const { seq: _seq, ...rest } = event;
    return rest;
  });
  const tirionCostMicros = list.flatMap((patient) => patient.clusters).reduce((sum, cluster) => sum + cluster.costMicros, 0);
  const watch = buildWatch(events);
  return { date, eventCount: events.length, patients: list, tirionCostMicros, ...(watch === undefined ? {} : { watch }), timeline };
}

/** Rebuild `<runDir>/report.json` from `<runDir>/events.jsonl`. */
export async function writeMinimalReport(runDir: string, date: string): Promise<string> {
  const events = await readEvents(join(runDir, 'events.jsonl'));
  const file = join(runDir, 'report.json');
  await writeJsonAtomic(file, redactDeep(buildMinimalReport(date, events)));
  return file;
}
