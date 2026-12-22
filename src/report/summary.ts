/** What the Markdown and the HTML report share: money, grouping of the clusters, and one-line text for the timeline. */
import { summarize } from '../log/events.ts';
import type { ClusterEntry, MinimalReport } from './minimal.ts';

export function dollars(micros: number): string {
  return `$${(micros / 1_000_000).toFixed(4)}`;
}

/** A value from the event log as one line of text; the log is data, so it may hold anything. */
export function text(value: unknown, max = 300): string {
  if (value === undefined || value === null) return '';
  const line = (typeof value === 'string' ? value : JSON.stringify(value)).replace(/\s+/g, ' ').trim();
  return line.length > max ? `${line.slice(0, max - 3)}...` : line;
}

export function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.map((item) => text(item)) : [];
}

/** Only web links become links. */
export function safeUrl(url: string): string | undefined {
  return /^https?:\/\/[^\s"'<>]+$/.test(url) ? url : undefined;
}

export interface Row {
  repo: string;
  cluster: ClusterEntry;
  prUrl?: string;
}

export interface Groups {
  fixed: Row[];
  needsHuman: Row[];
  /** Cut off by the rate limit on every retry: tried again next night. */
  deferred: Row[];
  other: Row[];
}

export function groupClusters(report: MinimalReport): Groups {
  const groups: Groups = { fixed: [], needsHuman: [], deferred: [], other: [] };
  for (const patient of report.patients) {
    for (const cluster of patient.clusters) {
      const prUrl = patient.pullRequests.find((pr) => pr.clusterId === cluster.clusterId)?.url;
      const row: Row = { repo: patient.repo, cluster, ...(prUrl === undefined ? {} : { prUrl }) };
      if (cluster.status === 'accepted') groups.fixed.push(row);
      else if (cluster.status === 'needs-human') groups.needsHuman.push(row);
      else if (cluster.status === 'deferred') groups.deferred.push(row);
      else groups.other.push(row);
    }
  }
  return groups;
}

export function timelineLine(event: Record<string, unknown>): string {
  const { ts, kind, ...rest } = event;
  return `${text(ts)} ${text(kind)} ${summarize(rest)}`.trim();
}

export function totalsLine(intake: Record<string, unknown> | undefined): string {
  if (intake === undefined) return 'no Windows run recorded';
  const counts = ['total', 'passed', 'failed', 'skipped'].filter((name) => intake[name] !== undefined).map((name) => `${name} ${text(intake[name])}`);
  return `${text(intake.status)}${counts.length > 0 ? `: ${counts.join(', ')}` : ''}${intake.detail === undefined ? '' : ` (${text(intake.detail)})`}`;
}
