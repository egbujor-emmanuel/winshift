import { useState } from 'react';
import { useNight } from '../data/night';
import { AGENTS } from '../data/view';
import type { AgentName } from '../data/view';
import { useElementWidth, useNarrow } from '../lib/size';
import { AgentEvents } from './AgentEvents';
import { AgentRow, NAME_WIDTH, ROW_HEIGHT, STACKED_ROW_HEIGHT, STACKED_TRACK_Y } from './AgentRow';
import { Connectors } from './Connectors';

/** The seven agents, one row each, on the night's time axis. One playhead fills every bar. */
export function CrewLanes() {
  const { spans, links, bounds, playhead, events } = useNight();
  const [selected, setSelected] = useState<AgentName | null>(null);
  const narrow = useNarrow();
  const [listRef, width] = useElementWidth<HTMLOListElement>();
  const rowHeight = narrow ? STACKED_ROW_HEIGHT : ROW_HEIGHT;
  const trackLeft = narrow ? 0 : NAME_WIDTH;
  const rowY = (index: number) => index * rowHeight + (narrow ? STACKED_TRACK_Y : rowHeight / 2);

  return (
    <section aria-labelledby="crew-heading" className="mx-auto w-full max-w-[1440px] px-4 min-[900px]:px-8">
      <h2 id="crew-heading" className="mb-3 text-[24px] font-semibold">The crew</h2>
      <div className="wall overflow-hidden">
        <div className="relative">
          <ol ref={listRef} className="m-0 list-none p-0">
            {AGENTS.map((agent) => (
              <AgentRow
                key={agent}
                agent={agent}
                spans={spans.filter((s) => s.agent === agent)}
                bounds={bounds}
                playhead={playhead}
                selected={selected === agent}
                narrow={narrow}
                onSelect={() => setSelected(selected === agent ? null : agent)}
              />
            ))}
          </ol>
          {/* Stacked on a phone, a curve between two tracks would cross the names in between: hand-offs are drawn only side by side. */}
          {width > 0 && !narrow && (
            <div className="pointer-events-none absolute top-0" style={{ left: trackLeft, width: width - trackLeft }}>
              <Connectors spans={spans} links={links} order={AGENTS} bounds={bounds} playhead={playhead} width={width - trackLeft} rowY={rowY} height={rowHeight * AGENTS.length} />
            </div>
          )}
        </div>
        {selected && <AgentEvents agent={selected} events={events} playhead={playhead} />}
      </div>
    </section>
  );
}
