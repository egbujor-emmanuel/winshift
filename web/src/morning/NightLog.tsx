import { useNight } from '../data/night';
import type { State } from '../data/view';
import { formatClock } from '../data/view';

const SHOWN = 14;

type LogLine = State['log'][number];

/** A run of heartbeats in a row, folded into one line: who watches a quiet night wants to see that it stayed quiet, once. */
interface Folded {
  first: LogLine;
  last: LogLine;
  count: number;
}

/** The log with each run of two or more heartbeats in a row folded into one entry. */
export function foldHeartbeats(log: readonly LogLine[]): Array<LogLine | Folded> {
  const out: Array<LogLine | Folded> = [];
  for (const line of log) {
    const previous = out.at(-1);
    if (line.kind !== 'heartbeat' || previous === undefined) {
      out.push(line);
    } else if ('count' in previous) {
      out[out.length - 1] = { ...previous, last: line, count: previous.count + 1 };
    } else if (previous.kind === 'heartbeat') {
      out[out.length - 1] = { first: previous, last: line, count: 2 };
    } else {
      out.push(line);
    }
  }
  return out;
}

const clock = (ts: string) => (ts === '' ? '' : formatClock(Date.parse(ts)));

/** The newest 14 entries of the night up to the playhead, newest first; heartbeats in a row read as one line. Text only. */
export function NightLog() {
  const { state } = useNight();
  const entries = foldHeartbeats(state.log).slice(-SHOWN).reverse();
  return (
    <section aria-labelledby="log-heading" className="mx-auto w-full max-w-[1440px] px-4 min-[900px]:px-8">
      <h2 id="log-heading" className="mb-3 text-[24px] font-semibold">The night log</h2>
      <div className="wall px-3 py-2">
        <ol className="mono m-0 list-none p-0 text-[13px]" aria-live="polite">
          {entries.length === 0 && <li className="text-slate">Nothing has happened yet.</li>}
          {entries.map((entry) =>
            'count' in entry ? (
              <li key={`${entry.first.seq}-${entry.first.ts}`} className="flex gap-3 py-0.5">
                <span className="shrink-0 text-slate">{clock(entry.last.ts)}</span>
                <span className="break-words text-slate">{`${entry.count} heartbeats from ${clock(entry.first.ts)} to ${clock(entry.last.ts)}: still running, nothing new.`}</span>
              </li>
            ) : (
              <li key={`${entry.seq}-${entry.ts}`} className="flex gap-3 py-0.5">
                <span className="shrink-0 text-slate">{clock(entry.ts)}</span>
                <span className="break-words">{entry.text}</span>
              </li>
            ),
          )}
        </ol>
      </div>
    </section>
  );
}
