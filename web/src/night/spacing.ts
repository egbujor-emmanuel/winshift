/** A label's place on screen, and how far along the floor it stands from the playhead (negative: behind it). */
export interface Spot {
  key: string;
  x: number;
  y: number;
  along: number;
}

/**
 * The keys of the labels to draw: walking from the playhead outward on each side, a label is drawn only if it is at
 * least `gap` pixels from the last one drawn on that side. The nearest label on a side is always drawn.
 */
export function spacedKeys(spots: readonly Spot[], gap: number): Set<string> {
  const shown = new Set<string>();
  for (const side of [1, -1]) {
    const walk = spots.filter((s) => (side > 0 ? s.along >= 0 : s.along < 0)).sort((a, b) => Math.abs(a.along) - Math.abs(b.along));
    let last: Spot | undefined;
    for (const spot of walk) {
      if (last && Math.hypot(spot.x - last.x, spot.y - last.y) < gap) continue;
      shown.add(spot.key);
      last = spot;
    }
  }
  return shown;
}
