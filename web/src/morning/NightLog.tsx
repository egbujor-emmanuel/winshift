import { useNight } from '../data/night';
import { formatClock } from '../data/view';

const SHOWN = 14;

/** The newest 14 lines of the night up to the playhead, newest first. Text only. */
export function NightLog() {
  const { state } = useNight();
  const lines = state.log.slice(-SHOWN).reverse();
  return (
    <section aria-labelledby="log-heading" className="mx-auto w-full max-w-[1440px] px-4 min-[900px]:px-8">
      <h2 id="log-heading" className="mb-3 text-[24px] font-semibold">The night log</h2>
      <div className="wall px-3 py-2">
        <ol className="mono m-0 list-none p-0 text-[13px]" aria-live="polite">
          {lines.length === 0 && <li className="text-slate">Nothing has happened yet.</li>}
          {lines.map((line) => (
            <li key={`${line.seq}-${line.ts}`} className="flex gap-3 py-0.5">
              <span className="shrink-0 text-slate">{line.ts === '' ? '' : formatClock(Date.parse(line.ts))}</span>
              <span className="break-words">{line.text}</span>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}
