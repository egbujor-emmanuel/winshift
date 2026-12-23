import { useEffect, useRef, useState } from 'react';
import { parseEventsText } from './view';
import type { ViewEvent } from './view';

export type Mode = 'replay' | 'live';

export interface Source {
  mode: Mode;
  events: ViewEvent[];
  /** Why the embedded night could not be read, when it could not. */
  problem?: string;
  /** A visitor's own night, opened in place of the embedded one. */
  open(events: ViewEvent[]): void;
}

const FLUSH_MS = 60;

interface Embedded {
  events: ViewEvent[];
  problem?: string;
}

/** The night embedded by `winshift view --static`, or undefined on a live page. */
export function readEmbedded(): Embedded | undefined {
  const block = document.getElementById('winshift-events');
  if (!block) return undefined;
  try {
    const value: unknown = JSON.parse(block.textContent ?? '');
    if (!Array.isArray(value)) throw new Error('not a list');
    return { events: parseEventsText(value.map((v) => JSON.stringify(v)).join('\n')).events };
  } catch {
    return { events: [], problem: 'The embedded events could not be read.' };
  }
}

/** Follow `/events`: every line of the file, then each new one. The server replays from the start after a reconnect. */
function followLive(onEvents: (events: ViewEvent[], replace: boolean) => void): () => void {
  const source = new EventSource('/events');
  let pending: ViewEvent[] = [];
  let replace = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const flush = () => {
    timer = undefined;
    onEvents(pending, replace);
    pending = [];
    replace = false;
  };
  source.onopen = () => {
    replace = true;
    pending = [];
  };
  source.onmessage = (message: MessageEvent<string>) => {
    pending.push(...parseEventsText(message.data).events);
    timer ??= setTimeout(flush, FLUSH_MS);
  };
  return () => {
    source.close();
    if (timer !== undefined) clearTimeout(timer);
  };
}

/** Replay mode when the page carries its night, live mode otherwise. */
export function useSource(): Source {
  const embedded = useRef<Embedded | undefined | null>(null);
  if (embedded.current === null) embedded.current = readEmbedded();
  const [events, setEvents] = useState<ViewEvent[]>(embedded.current?.events ?? []);
  const [opened, setOpened] = useState(false);
  const mode: Mode = embedded.current || opened ? 'replay' : 'live';

  useEffect(() => {
    if (embedded.current || opened) return undefined;
    return followLive((incoming, replace) => setEvents((known) => (replace ? incoming : [...known, ...incoming])));
  }, [opened]);

  const open = (next: ViewEvent[]) => {
    setOpened(true);
    setEvents(next);
  };
  return { mode, events, problem: embedded.current?.problem, open };
}
