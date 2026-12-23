import { Pause, Play } from 'lucide-react';
import { useControls } from '../data/controls';
import { useNight } from '../data/night';
import { SPEEDS } from '../data/playback';
import { formatClock, formatDuration } from '../data/view';
import { cn } from '../lib/cn';
import { ScrubRail } from './ScrubRail';

const control = 'inline-flex h-9 items-center justify-center gap-2 rounded-[4px] border border-edge px-3 text-[13px] text-paper hover:bg-edge';

/** Sticky at the bottom: play and pause, the rail across the night, the clock, and the speed. */
export function Transport() {
  const { mode, bounds, playhead } = useNight();
  const { playback } = useControls();
  const clock = `${formatClock(playhead)} UTC, ${formatDuration(playhead - bounds.start)} into the night`;
  const live = mode === 'live';
  return (
    <footer className="sticky bottom-0 z-10 border-t border-edge bg-ink/95 px-4 pb-2 pt-3 min-[900px]:px-8" aria-label="Playback">
      <div className="mx-auto flex max-w-[1440px] flex-wrap items-start gap-x-4 gap-y-2 max-[599px]:gap-x-2">
        <button type="button" className={cn(control, 'w-24 bg-wall max-[599px]:order-1 max-[599px]:w-20')} onClick={playback.toggle} disabled={playback.following} aria-label={playback.playing ? 'Pause' : 'Play'}>
          {playback.playing ? <Pause size={16} aria-hidden="true" /> : <Play size={16} aria-hidden="true" />}
          {playback.playing ? 'Pause' : 'Play'}
        </button>
        <ScrubRail className="max-[599px]:order-4 max-[599px]:basis-full" bounds={bounds} playhead={playhead} onSeek={playback.seek} />
        <p className="order-last w-full text-[13px] text-slate min-[900px]:order-none min-[900px]:w-[22rem] min-[900px]:pt-2 max-[599px]:order-2 max-[599px]:min-w-0 max-[599px]:flex-1 max-[599px]:basis-0 max-[599px]:leading-tight" aria-live="off">
          {playback.following ? 'Following the night' : clock}
        </p>
        <div className="flex gap-1 max-[599px]:order-3" role="group" aria-label="Speed">
          {SPEEDS.map((speed) => (
            <button key={speed} type="button" className={cn(control, 'w-14 max-[599px]:w-11 max-[599px]:px-0', playback.speed === speed && 'border-slate bg-edge')} aria-pressed={playback.speed === speed} onClick={() => playback.setSpeed(speed)}>
              {speed}x
            </button>
          ))}
        </div>
        {live && !playback.following && (
          <button type="button" className={cn(control, 'max-[599px]:order-5')} onClick={playback.backToNow}>
            Back to now
          </button>
        )}
      </div>
    </footer>
  );
}
