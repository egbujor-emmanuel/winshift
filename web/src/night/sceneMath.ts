import { formatClock } from '../data/view';
import type { Marker, MarkerKind, PluggedGap, ViewEvent } from '../data/view';
import type { Bounds } from '../data/playback';

/** The night is a ward floor this long, in scene units; the same mapping draws the SVG. */
export const LENGTH = 120;
export const LANE_GAP = 3.4;
const HOUR_MS = 3_600_000;

export const COLORS = {
  ink: '#0f1b2d',
  wall: '#16263d',
  edge: '#22354f',
  dawn: '#f2a93b',
  fail: '#e0524a',
  pass: '#4c9be8',
  slate: '#8da2b8',
} as const;

/** What stands on a lane for each kind: its colour, and its height in scene units. */
export const MARKER_LOOK: Readonly<Record<MarkerKind, { color: string; height: number }>> = {
  cluster: { color: COLORS.slate, height: 1.1 },
  fix: { color: COLORS.dawn, height: 1.8 },
  accepted: { color: COLORS.pass, height: 2.3 },
  'needs-person': { color: COLORS.fail, height: 2.7 },
  rejected: { color: COLORS.fail, height: 0.55 },
  pr: { color: COLORS.pass, height: 3.6 },
};

/** Minutes of the night a column takes to rise once the playhead has passed it. */
export const RISE_MS = 4 * 60_000;

/** Where a time stands along the floor, 0 to LENGTH. */
export function xOf(bounds: Bounds, t: number): number {
  return ((t - bounds.start) / Math.max(1, bounds.end - bounds.start)) * LENGTH;
}

export const laneZ = (index: number): number => -index * LANE_GAP;

/** The patients of the night, in the order the night works them. */
export function lanesOf(events: readonly ViewEvent[]): string[] {
  const repos: string[] = [];
  const add = (v: unknown) => {
    if (typeof v === 'string' && v !== '' && !repos.includes(v)) repos.push(v);
  };
  const start = events.find((e) => e.kind === 'night.start');
  if (Array.isArray(start?.patients)) start.patients.forEach(add);
  for (const e of events) if (e.kind === 'patient.start') add(e.repo);
  return repos;
}

export const repoName = (repo: string): string => repo.split('/')[1] ?? repo;

/** The hour lines: the start of the night, then every hour after it. */
export function hourTicks(bounds: Bounds): Array<{ t: number; label: string }> {
  const ticks: Array<{ t: number; label: string }> = [];
  for (let t = bounds.start; t <= bounds.end + 1000 && ticks.length < 48; t += HOUR_MS) ticks.push({ t, label: formatClock(t) });
  return ticks;
}

export function gapAt(gaps: readonly PluggedGap[], t: number): PluggedGap | undefined {
  return gaps.find((g) => t >= g.from && t < g.to);
}

/** The gap whose notice is on screen: while it lasts, and ten minutes after the night resumed. */
export function noticeAt(gaps: readonly PluggedGap[], t: number): PluggedGap | undefined {
  return gaps.find((g) => t >= g.from && t < g.to + 10 * 60_000);
}

const mix = (a: number, b: number, k: number) => Math.round(a + (b - a) * k);

function lerpColor(from: string, to: string, k: number): string {
  const channel = (hex: string, at: number) => Number.parseInt(hex.slice(at, at + 2), 16);
  const part = (at: number) => mix(channel(from, at), channel(to, at), k).toString(16).padStart(2, '0');
  return `#${part(1)}${part(3)}${part(5)}`;
}

/** The sky from night ink at the start to a dim dawn at the end; only the very top edge warms towards brown. */
export function skyOf(progress: number): { top: string; body: string } {
  const k = Math.min(1, Math.max(0, progress));
  return { body: lerpColor(COLORS.ink, '#2a2f45', k), top: lerpColor(COLORS.ink, '#5a4636', k) };
}

export const skyCss = (progress: number): string => {
  const { top, body } = skyOf(progress);
  return `linear-gradient(180deg, ${top} 0%, ${body} 12%, ${body} 100%)`;
};

/** How far the playhead has moved through the night, 0 to 1. */
export const progressOf = (bounds: Bounds, t: number): number => (t - bounds.start) / Math.max(1, bounds.end - bounds.start);

/** 0 to 1 for a marker's column: grows once the playhead passes it. */
export const riseOf = (marker: Marker, playhead: number): number => Math.min(1, Math.max(0, (playhead - marker.t) / RISE_MS));
