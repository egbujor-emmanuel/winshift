import { createContext, useContext, useMemo } from 'react';
import type { ReactNode } from 'react';
import type { Mode } from './source';
import type { Bounds } from './playback';
import { agentSpans, checkpoints, handoffs, markers, nightBounds, pulses, stateAt } from './view';
import type { Beat, Handoff, Marker, PluggedGap, Span, State, ViewEvent } from './view';

/** Everything the page shows, derived once from the events and the playhead. */
export interface Night {
  mode: Mode;
  events: ViewEvent[];
  bounds: Bounds;
  playhead: number;
  /** The state of the night at the playhead. */
  state: State;
  spans: Span[];
  links: Handoff[];
  markers: Marker[];
  beats: Beat[];
  gaps: PluggedGap[];
  /** The fork each repo's draft PRs were opened on, from `pr.opened`. */
  forks: ReadonlyMap<string, string>;
  reduced: boolean;
}

const NightContext = createContext<Night | null>(null);

export function useNight(): Night {
  const night = useContext(NightContext);
  if (!night) throw new Error('useNight needs a NightProvider');
  return night;
}

export function NightProvider({ value, children }: { value: Night; children: ReactNode }) {
  return <NightContext.Provider value={value}>{children}</NightContext.Provider>;
}

/** The part of the model that depends only on the events; it is recomputed when a new event arrives. */
function fromEvents(events: ViewEvent[]) {
  const forks = new Map<string, string>();
  for (const e of events) {
    if (e.kind === 'pr.opened' && typeof e.repo === 'string' && typeof e.fork === 'string') forks.set(e.repo, e.fork);
  }
  const spans = agentSpans(events);
  return { bounds: nightBounds(events), spans, links: handoffs(spans), markers: markers(events), ...pulses(events), forks, points: checkpoints(events) };
}

export function useNightModel(events: ViewEvent[], mode: Mode, reduced: boolean, playhead: number): Night {
  const derived = useMemo(() => fromEvents(events), [events]);
  const state = useMemo(() => stateAt(events, playhead, derived.points), [events, playhead, derived.points]);
  const { bounds, spans, links, markers: found, beats, gaps, forks } = derived;
  return useMemo(() => ({ mode, events, bounds, playhead, state, spans, links, markers: found, beats, gaps, forks, reduced }), [mode, events, bounds, playhead, state, spans, links, found, beats, gaps, forks, reduced]);
}
