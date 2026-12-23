import { FolderOpen, RotateCcw } from 'lucide-react';
import { useRef } from 'react';
import { useControls } from '../data/controls';
import { useNight } from '../data/night';
import { formatClock } from '../data/view';
import type { State } from '../data/view';

const button = 'inline-flex items-center gap-2 rounded-[4px] border border-edge bg-wall px-3 py-1.5 text-[13px] text-paper hover:bg-edge';

/** "Night of 22 December, 19:46 to 01:46 UTC". */
export function nightTitle(start: number, end: number): string {
  const day = new Date(start).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC' });
  return `Night of ${day}, ${formatClock(start)} to ${formatClock(end)} UTC`;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** What the night did so far, in one line: "31 tests failed only on Windows. 6 draft PRs, 1 cluster left for a person, Tirion $3.14." */
export function headlineOf(totals: State['totals']): string {
  if (totals.failed === 0) return '';
  const failed = `${plural(totals.windowsOnly, 'test', 'tests')} failed only on Windows.`;
  const parts = [plural(totals.prs, 'draft PR', 'draft PRs')];
  if (totals.needsPerson > 0) parts.push(`${plural(totals.needsPerson, 'cluster', 'clusters')} left for a person`);
  if (totals.costMicros !== undefined) parts.push(`Tirion $${(totals.costMicros / 1e6).toFixed(2)}`);
  return `${failed} ${parts.join(', ')}.`;
}

/** On a phone the scene has no room for the summary line, so it sits just under the scene instead. */
export function PhoneHeadline() {
  const { state } = useNight();
  const headline = headlineOf(state.totals);
  return headline ? <p className="px-4 pt-3 text-[15px] text-paper min-[600px]:hidden">{headline}</p> : null;
}

/** The name and the night top left; top right, "Live" or the replay controls. */
export function NightOverlay() {
  const { mode, bounds, state } = useNight();
  const headline = headlineOf(state.totals);
  const { playback, openFile, opened } = useControls();
  const picker = useRef<HTMLInputElement>(null);

  return (
    <div className="pointer-events-none absolute inset-x-0 top-0 flex items-start justify-between gap-4 px-4 pt-4 min-[900px]:px-8 min-[900px]:pt-6">
      <div>
        <h1 className="display text-[24px] font-semibold leading-tight">WinShift</h1>
        {bounds.end > bounds.start && <p className="text-[15px] text-slate">{nightTitle(bounds.start, bounds.end)}</p>}
        {headline && <p className="mt-1 text-[15px] text-paper max-[599px]:hidden">{headline}</p>}
      </div>
      <div className="pointer-events-auto flex flex-col items-end gap-2">
        {mode === 'live' ? (
          <p className="inline-flex items-center gap-2 rounded-[4px] border border-edge bg-wall px-3 py-1.5 text-[13px]">
            <span className="size-2 rounded-full bg-dawn" aria-hidden="true" />
            Live
          </p>
        ) : (
          <div className="flex flex-wrap justify-end gap-2">
            <button type="button" className={button} onClick={playback.replay}>
              <RotateCcw size={14} aria-hidden="true" />
              Replay the night
            </button>
            <button type="button" className={button} onClick={() => picker.current?.click()}>
              <FolderOpen size={14} aria-hidden="true" />
              Open a night
            </button>
            <input
              ref={picker}
              type="file"
              accept=".jsonl,.json,.txt,application/json"
              className="sr-only"
              tabIndex={-1}
              aria-label="Open a night: pick an events.jsonl file"
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) openFile(file);
                event.target.value = '';
              }}
            />
          </div>
        )}
        {opened && (
          <p role="status" className={`max-w-[28rem] text-right text-[13px] ${opened.ok ? 'text-slate' : 'text-fail-on-dark'}`}>
            {opened.message}
          </p>
        )}
      </div>
    </div>
  );
}
