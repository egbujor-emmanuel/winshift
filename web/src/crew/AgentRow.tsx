import type { AgentName, Span } from '../data/view';
import type { Bounds } from '../data/playback';
import { cn } from '../lib/cn';
import { DISPLAY, JOBS, STATUS_WORDS, barColor, fillOf, rowStatus } from './crewModel';

export const ROW_HEIGHT = 52;
export const STACKED_ROW_HEIGHT = 84;
/** Under 900px: the name and job take their own 44px line, the 32px track sits under it, 4px of air above and below. */
export const STACKED_TRACK_Y = 4 + 44 + 16;
export const NAME_WIDTH = 250;

interface Props {
  agent: AgentName;
  spans: readonly Span[];
  bounds: Bounds;
  playhead: number;
  selected: boolean;
  narrow: boolean;
  onSelect(): void;
}

const percent = (value: number) => `${(value * 100).toFixed(3)}%`;

/** One agent: its name and job, then its spans as bars on the night's time axis. A bar fills up to the playhead. */
export function AgentRow({ agent, spans, bounds, playhead, selected, narrow, onSelect }: Props) {
  const status = rowStatus(spans, playhead);
  const working = status === 'running';
  const length = Math.max(1, bounds.end - bounds.start);
  return (
    <li className={cn('border-t border-edge first:border-t-0', narrow ? 'flex flex-col justify-center' : 'grid items-center')} style={narrow ? { height: STACKED_ROW_HEIGHT } : { height: ROW_HEIGHT, gridTemplateColumns: `${NAME_WIDTH}px 1fr` }}>
      <button type="button" aria-expanded={selected} onClick={onSelect} className={cn('min-w-0 px-3 text-left hover:bg-edge/40', narrow && 'flex h-11 w-full shrink-0 flex-col justify-center overflow-hidden')}>
        <span className={cn('block text-[15px] font-semibold', working ? 'text-dawn' : 'text-paper')}>
          {DISPLAY[agent]}
          <span className="ml-2 text-[13px] font-normal text-slate">{STATUS_WORDS[status]}</span>
        </span>
        <span className="block truncate text-[13px] text-slate">{JOBS[agent]}</span>
      </button>
      <div className={cn('relative h-8 px-3', narrow && 'w-full shrink-0')}>
        <div className="relative h-full">
          {spans.map((span, index) => (
            <div key={`${span.start}-${span.clusterId ?? span.repo}-${index}`} className="absolute top-1 h-6" style={{ left: percent((span.start - bounds.start) / length), width: percent((span.end - span.start) / length), minWidth: 4 }} title={`${span.label}: ${span.detail}`}>
              <div className="absolute inset-0 rounded-[2px] border border-edge" />
              <div className="absolute inset-0 rounded-[2px]" style={{ background: barColor(span, playhead), clipPath: `inset(0 ${(100 * (1 - fillOf(span, playhead))).toFixed(2)}% 0 0)` }} />
              {span.attempt !== undefined && span.attempt > 1 && span.agent === 'Fixer' && (
                <span className="absolute -top-1 right-0 rounded-[4px] bg-ink px-1 text-[13px] leading-none text-paper">×{span.attempt}</span>
              )}
            </div>
          ))}
        </div>
      </div>
    </li>
  );
}
