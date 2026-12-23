import { useMemo } from 'react';
import { describe, formatClock } from '../data/view';
import type { AgentName, ViewEvent } from '../data/view';
import { AGENT_KINDS, DISPLAY } from './crewModel';

interface Props {
  agent: AgentName;
  events: readonly ViewEvent[];
  playhead: number;
}

/** What the chosen agent has done so far, as plain sentences. */
export function AgentEvents({ agent, events, playhead }: Props) {
  const mine = useMemo(() => events.filter((e) => AGENT_KINDS[agent].includes(e.kind)), [events, agent]);
  const sofar = mine.filter((e) => Date.parse(e.ts ?? '') <= playhead);
  return (
    <div className="border-t border-edge px-3 py-3" aria-live="polite">
      <h3 className="text-[15px] font-semibold">{DISPLAY[agent]}: what it has done so far</h3>
      {sofar.length === 0 ? (
        <p className="mt-1 text-[13px] text-slate">Nothing yet at this point in the night.</p>
      ) : (
        <ol className="mt-2 max-h-64 overflow-auto text-[13px]">
          {sofar.map((e, index) => (
            <li key={`${e.seq ?? index}`} className="flex gap-3 py-0.5">
              <span className="mono shrink-0 text-slate">{formatClock(Date.parse(e.ts ?? ''))}</span>
              <span>{describe(e)}</span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
