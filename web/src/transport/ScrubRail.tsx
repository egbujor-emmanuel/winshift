import { useRef } from 'react';
import type { KeyboardEvent, PointerEvent } from 'react';
import type { Bounds } from '../data/playback';
import { formatClock } from '../data/view';
import { cn } from '../lib/cn';
import { useBelow } from '../lib/size';
import { hourTicks } from '../night/sceneMath';

interface Props {
  className?: string;
  bounds: Bounds;
  playhead: number;
  onSeek(t: number): void;
}

const STEP_MS = 60_000;
const BIG_STEP_MS = 10 * 60_000;
const PHONE_LABELS = 4;

/** On a phone: the first tick, the last, and two evenly spaced between; fewer if the night has fewer. */
export function phoneTicks<T>(ticks: readonly T[]): T[] {
  if (ticks.length <= PHONE_LABELS) return [...ticks];
  const last = ticks.length - 1;
  return Array.from({ length: PHONE_LABELS }, (_, i) => ticks[Math.round((i * last) / (PHONE_LABELS - 1))]);
}

/** The rail across the whole night: hour ticks, a dawn knob, and a keyboard slider (arrows, Page keys, Home, End). */
export function ScrubRail({ className, bounds, playhead, onSeek }: Props) {
  const rail = useRef<HTMLDivElement>(null);
  const phone = useBelow(600);
  const all = hourTicks(bounds);
  const ticks = phone ? phoneTicks(all) : all;
  const length = Math.max(1, bounds.end - bounds.start);
  const share = (t: number) => Math.min(1, Math.max(0, (t - bounds.start) / length));

  const seekAt = (clientX: number) => {
    const box = rail.current?.getBoundingClientRect();
    if (box && box.width > 0) onSeek(bounds.start + ((clientX - box.left) / box.width) * length);
  };
  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    event.currentTarget.setPointerCapture(event.pointerId);
    seekAt(event.clientX);
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (event.currentTarget.hasPointerCapture(event.pointerId)) seekAt(event.clientX);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const moves: Record<string, number> = { ArrowRight: playhead + STEP_MS, ArrowUp: playhead + STEP_MS, ArrowLeft: playhead - STEP_MS, ArrowDown: playhead - STEP_MS, PageUp: playhead + BIG_STEP_MS, PageDown: playhead - BIG_STEP_MS, Home: bounds.start, End: bounds.end };
    if (!Object.hasOwn(moves, event.key)) return;
    event.preventDefault();
    onSeek(moves[event.key]);
  };

  return (
    <div className={cn('relative h-10 min-w-0 flex-1 select-none', className)}>
      <div
        ref={rail}
        role="slider"
        tabIndex={0}
        aria-label="Time in the night"
        aria-valuemin={bounds.start}
        aria-valuemax={bounds.end}
        aria-valuenow={Math.round(playhead)}
        aria-valuetext={`${formatClock(playhead)} UTC`}
        className="absolute inset-x-0 top-0 h-6 cursor-pointer touch-none"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onKeyDown={onKeyDown}
      >
        <div className="absolute inset-x-0 top-[11px] h-0.5 bg-edge" />
        <div className="absolute left-0 top-[11px] h-0.5 bg-dawn" style={{ width: `${share(playhead) * 100}%` }} />
        <div className="absolute top-[5px] size-3.5 -translate-x-1/2 rounded-full border-2 border-ink bg-dawn" style={{ left: `${share(playhead) * 100}%` }} />
      </div>
      <div className="pointer-events-none absolute inset-x-0 top-6" aria-hidden="true">
        {ticks.map((tick, index) => (
          <span key={tick.t} className={cn('absolute top-0 text-[13px] leading-4 text-slate', !phone && 'max-[899px]:even:hidden')} style={{ left: `${share(tick.t) * 100}%`, transform: index === 0 ? undefined : index === ticks.length - 1 ? 'translateX(-100%)' : 'translateX(-50%)' }}>
            {tick.label}
          </span>
        ))}
      </div>
    </div>
  );
}
