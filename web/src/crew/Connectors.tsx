import type { Bounds } from '../data/playback';
import type { Handoff, Span, AgentName } from '../data/view';
import { COLORS } from '../night/sceneMath';

interface Props {
  spans: readonly Span[];
  links: readonly Handoff[];
  order: readonly AgentName[];
  bounds: Bounds;
  playhead: number;
  width: number;
  /** the y of the middle of each row's track */
  rowY(index: number): number;
  height: number;
}

/** A hand-off takes this long to draw once the playhead is past it, in the night's own time. */
const DRAW_MS = 3 * 60_000;
const INSET = 12;

/** Thin curves from one agent's bar to the next, drawn (stroke-dashoffset) as the playhead passes each hand-off. */
export function Connectors({ spans, links, order, bounds, playhead, width, rowY, height }: Props) {
  const length = Math.max(1, bounds.end - bounds.start);
  const inner = Math.max(1, width - INSET * 2);
  const x = (t: number) => INSET + ((t - bounds.start) / length) * inner;
  return (
    <svg className="pointer-events-none absolute left-0 top-0" width={width} height={height} aria-hidden="true" focusable="false">
      {links.map(({ from, to }) => {
        const a = spans[from];
        const b = spans[to];
        const x1 = x(a.end);
        const x2 = Math.max(x(b.start), x1);
        const y1 = rowY(order.indexOf(a.agent));
        const y2 = rowY(order.indexOf(b.agent));
        const mid = x1 + (x2 - x1) / 2;
        const drawn = Math.min(1, Math.max(0, (playhead - a.end) / Math.max(DRAW_MS, b.start - a.end)));
        return (
          <path
            key={`${from}-${to}`}
            d={`M ${x1} ${y1} C ${mid} ${y1}, ${mid} ${y2}, ${x2} ${y2}`}
            fill="none"
            stroke={COLORS.slate}
            strokeWidth={1}
            pathLength={1}
            strokeDasharray={1}
            strokeDashoffset={1 - drawn}
            opacity={drawn > 0 ? 0.8 : 0}
          />
        );
      })}
    </svg>
  );
}
