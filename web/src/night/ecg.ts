import type { Bounds } from '../data/playback';
import type { Beat, PluggedGap } from '../data/view';
import { COLORS, xOf } from './sceneMath';

export interface Ecg {
  /** x, y, z of every vertex; the line is drawn up to the playhead by its draw range. */
  positions: Float32Array;
  /** r, g, b of every vertex: dawn, or flat red inside a gap. */
  colors: Float32Array;
  /** the x of every vertex, to find how many are behind the playhead. */
  xs: Float32Array;
}

/** One heartbeat, as (offset along x, height): a small lift, a sharp spike, a dip, back to the baseline. */
const SPIKE: ReadonlyArray<readonly [number, number]> = [[-0.5, 0], [-0.3, 0.14], [-0.15, 0], [0, 1.25], [0.12, -0.45], [0.26, 0], [0.5, 0]];
const MAX_STEP = 0.4;
/** The baseline floats above the floor so the dip below it stays in view. */
export const BASE = 0.6;

const rgb = (hex: string): [number, number, number] => [Number.parseInt(hex.slice(1, 3), 16) / 255, Number.parseInt(hex.slice(3, 5), 16) / 255, Number.parseInt(hex.slice(5, 7), 16) / 255];

/** The points of the line as (x, height), a baseline with a spike at every beat, no two points further apart than MAX_STEP. */
function outline(beats: readonly number[], length: number): Array<[number, number]> {
  const points: Array<[number, number]> = [[0, 0]];
  const push = (x: number, y: number) => {
    const [lastX, lastY] = points[points.length - 1];
    if (x < lastX) return;
    const pieces = Math.ceil((x - lastX) / MAX_STEP);
    for (let i = 1; i < pieces; i += 1) points.push([lastX + ((x - lastX) * i) / pieces, lastY]);
    points.push([x, y]);
  };
  for (const at of beats) for (const [dx, dy] of SPIKE) push(Math.min(length, Math.max(0, at + dx)), dy);
  push(length, 0);
  return points;
}

/**
 * The heartbeat line of one lane: the beats that belong to it, flat in between, red and flat inside a gap.
 * @param beats the beats on this lane, or on no lane in particular
 */
export function buildEcg(beats: readonly Beat[], gaps: readonly PluggedGap[], bounds: Bounds, z: number): Ecg {
  const xsOfBeats = beats.map((b) => xOf(bounds, b.t)).sort((a, b) => a - b);
  const points = outline(xsOfBeats, xOf(bounds, bounds.end));
  const positions = new Float32Array(points.length * 3);
  const colors = new Float32Array(points.length * 3);
  const xs = new Float32Array(points.length);
  const gapSpans = gaps.map((g) => [xOf(bounds, g.from), xOf(bounds, g.to)] as const);
  const dawn = rgb(COLORS.dawn);
  const red = rgb(COLORS.fail);
  points.forEach(([x, y], i) => {
    const inGap = gapSpans.some(([from, to]) => x >= from && x <= to);
    positions.set([x, BASE + (inGap ? 0 : y), z], i * 3);
    colors.set(inGap ? red : dawn, i * 3);
    xs[i] = x;
  });
  return { positions, colors, xs };
}

/** How many vertices lie at or behind `x`, so the draw range can follow the playhead. */
export function countBehind(xs: Float32Array, x: number): number {
  let low = 0;
  let high = xs.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (xs[mid] <= x) low = mid + 1;
    else high = mid;
  }
  return low;
}
