/**
 * The watch phase in the morning report: per round the retries, what upstream did (new failures, fixed upstream,
 * unchanged) and the rechecked draft PRs. Built from the event log only; a round repeated by a resumed night counts once
 * (the last event of a kind per round and repo wins).
 */
import { text } from './summary.ts';

type Event = Record<string, unknown> & { kind: string };

export interface RecheckedPr {
  repo: string;
  clusterId: string;
  status: string;
}

export interface WatchRound {
  round: number;
  startedAt?: string;
  retried: number;
  accepted: number;
  newFailures: number;
  fixedUpstream: number;
  unchanged: number;
  rechecked: RecheckedPr[];
  conflicts: RecheckedPr[];
}

export interface WatchReport {
  rounds: WatchRound[];
  stopRequested: boolean;
}

const COUNT_KINDS: Record<string, 'newFailures' | 'fixedUpstream' | 'unchanged'> = { 'watch.new_failures': 'newFailures', 'watch.fixed_upstream': 'fixedUpstream', 'watch.unchanged': 'unchanged' };

function number(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function roundOf(rounds: Map<number, WatchRound>, round: number): WatchRound {
  let entry = rounds.get(round);
  if (entry === undefined) {
    entry = { round, retried: 0, accepted: 0, newFailures: 0, fixedUpstream: 0, unchanged: 0, rechecked: [], conflicts: [] };
    rounds.set(round, entry);
  }
  return entry;
}

function applyCount(entry: WatchRound, event: Event, counts: Map<string, number>): void {
  const field = COUNT_KINDS[event.kind];
  if (field === undefined) return;
  counts.set(`${event.kind}|${entry.round}|${text(event.repo)}`, number(event.count));
  entry[field] = [...counts].filter(([key]) => key.startsWith(`${event.kind}|${entry.round}|`)).reduce((sum, [, count]) => sum + count, 0);
}

function applyPr(entry: WatchRound, event: Event): void {
  const pr: RecheckedPr = { repo: text(event.repo), clusterId: text(event.clusterId), status: text(event.status) };
  const list = event.kind === 'pr.conflict' ? entry.conflicts : entry.rechecked;
  const at = list.findIndex((item) => item.repo === pr.repo && item.clusterId === pr.clusterId);
  if (at >= 0) list.splice(at, 1, pr);
  else list.push(pr);
}

/** The watch section, or `undefined` when the night had no watch phase. */
export function buildWatch(events: readonly Event[]): WatchReport | undefined {
  const rounds = new Map<number, WatchRound>();
  const counts = new Map<string, number>();
  for (const event of events) {
    if (!event.kind.startsWith('watch.') && event.kind !== 'pr.rechecked' && event.kind !== 'pr.conflict') continue;
    if (typeof event.round !== 'number') continue;
    const entry = roundOf(rounds, event.round);
    if (event.kind === 'watch.round') entry.startedAt = text(event.startedAt);
    else if (event.kind === 'watch.round_done') Object.assign(entry, { retried: number(event.retried), accepted: number(event.accepted) });
    else if (event.kind === 'pr.rechecked' || event.kind === 'pr.conflict') applyPr(entry, event);
    else applyCount(entry, event, counts);
  }
  const stopRequested = events.some((event) => event.kind === 'night.stop_requested');
  if (rounds.size === 0 && !stopRequested) return undefined;
  return { rounds: [...rounds.values()].sort((a, b) => a.round - b.round), stopRequested };
}

function roundLine(round: WatchRound): string {
  const prs = round.rechecked.map((pr) => `${pr.repo} ${pr.clusterId} ${pr.status}`);
  const conflicts = round.conflicts.map((pr) => `${pr.repo} ${pr.clusterId}`);
  return `round ${round.round}${round.startedAt === undefined ? '' : ` at ${round.startedAt}`}: retried ${round.retried} (accepted ${round.accepted}), new failures ${round.newFailures}, fixed upstream ${round.fixedUpstream}, unchanged ${round.unchanged}, PRs rechecked ${round.rechecked.length}${prs.length === 0 ? '' : ` (${prs.join('; ')})`}${conflicts.length === 0 ? '' : `, rebase conflicts: ${conflicts.join('; ')}`}`;
}

/** One line per round, plus the manual stop; the Markdown and the HTML both render these. */
export function watchLines(watch: WatchReport): string[] {
  const lines = watch.rounds.length === 0 ? ['No watch round ran.'] : watch.rounds.map(roundLine);
  return watch.stopRequested ? [...lines, 'The shift was ended by a STOP file (manual stop).'] : lines;
}
