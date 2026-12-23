/**
 * Everything the night board derives from a run's events, in plain JavaScript so `node --test` and Sonar see it and
 * the browser loads it as it is. The React components only render what these functions return. Pure: no clock.
 *
 * @typedef {import('./state.js').ViewEvent} ViewEvent
 * @typedef {import('./state.js').State} State
 * @typedef {{ times: number[], states: State[] }} Checkpoints the event times (never going back) and the state after every 25 events
 * @typedef {{ t: number, repo: string }} Beat
 * @typedef {{ from: number, to: number, completedStepIds: string[], nextStepIds: string[] }} PluggedGap
 * @typedef {'cluster' | 'fix' | 'accepted' | 'pr' | 'needs-person' | 'rejected'} MarkerKind
 * @typedef {{ t: number, repo: string, kind: MarkerKind, label: string, clusterId: string, number?: number, url?: string }} Marker
 * @typedef {{ text: string, kind: 'plain' | 'backslash' | 'drive' }} EvidencePart
 */
import { initialState, reduce, viewState } from './state.js';

export { AGENTS, agentSpans, handoffs } from './spans.js';
export { formatClock, formatDuration, gapSentences, morningSentence } from './format.js';
export { CHECKS, checkStates } from './checks.js';

const CHECKPOINT_EVERY = 25;
const REPO_PHASE = /^([^\s/]+\/[^\s/]+) (?:intake|prepare)$/;
const WINDOWS_PARTS = /\\|(?<![A-Za-z0-9])[A-Za-z]:(?=[\\/]|$)/g;

/** What the board calls each cause. @type {Readonly<Record<string, string>>} */
export const CAUSE_LABELS = { PATH_SEPARATOR: 'Path separator', DRIVE_LETTER: 'Drive letter', SHORT_PATH: 'Short path', OTHER: 'Other' };

/** @type {(v: unknown) => string} */
const str = (v) => (typeof v === 'string' ? v : '');
/** @type {(v: unknown) => string[]} */
const strings = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []);
/** @type {(e: ViewEvent) => number} */
const timeOf = (e) => Date.parse(str(e.ts));

/** The time of every event, never going back, so a prefix of the events is the events up to a time.
 * @type {(events: readonly ViewEvent[]) => number[]} */
const monotoneTimes = (events) => {
  let last = 0;
  return events.map((e) => {
    const t = timeOf(e);
    last = Number.isNaN(t) ? last : Math.max(last, t);
    return last;
  });
};

/**
 * The reduced state after every 25 events, built once so scrubbing reduces at most 24 events.
 * @param {readonly ViewEvent[]} events events in `seq` order
 * @returns {Checkpoints}
 */
export function checkpoints(events) {
  const states = [initialState()];
  let state = states[0];
  events.forEach((event, index) => {
    state = reduce(state, event);
    if ((index + 1) % CHECKPOINT_EVERY === 0) states.push(state);
  });
  return { times: monotoneTimes(events), states };
}

/** How many of the sorted `times` are at or before `t`. @type {(times: readonly number[], t: number) => number} */
const countUpTo = (times, t) => {
  let low = 0;
  let high = times.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (times[mid] <= t) low = mid + 1;
    else high = mid;
  }
  return low;
};

/** @type {WeakMap<readonly ViewEvent[], Checkpoints>} */
const cache = new WeakMap();

/**
 * The `viewState` of the events with `ts <= t` (milliseconds since the epoch).
 * @param {readonly ViewEvent[]} events events in `seq` order
 * @param {number} t
 * @param {Checkpoints} [known] the checkpoints of `events`; built, and kept per array, when left out
 * @returns {State}
 */
export function stateAt(events, t, known) {
  let points = known ?? cache.get(events);
  if (!points) {
    points = checkpoints(events);
    cache.set(events, points);
  }
  const count = countUpTo(points.times, t);
  const from = Math.floor(count / CHECKPOINT_EVERY);
  let state = points.states[from] ?? initialState();
  for (let i = from * CHECKPOINT_EVERY; i < count; i += 1) state = reduce(state, events[i]);
  return state;
}

/**
 * The night from `night.start` to `night.end`, or to the last event while it is live. Milliseconds; an empty night is 0 to 0.
 * @param {readonly ViewEvent[]} events
 * @returns {{ start: number, end: number }}
 */
export function nightBounds(events) {
  const times = monotoneTimes(events);
  if (events.length === 0) return { start: 0, end: 0 };
  const first = events.find((e) => e.kind === 'night.start') ?? events[0];
  const last = events.find((e) => e.kind === 'night.end') ?? events[events.length - 1];
  const start = Number.isNaN(timeOf(first)) ? times[0] : timeOf(first);
  const end = Number.isNaN(timeOf(last)) ? times[times.length - 1] : timeOf(last);
  return { start, end: Math.max(start, end) };
}

/**
 * Where the playhead starts. A finished night (replay) opens on its end, so the page shows the night as it was; a
 * replay that is asked to play (`?autoplay`) starts at the beginning, and live mode starts at the beginning and then
 * follows the newest event.
 * @param {'replay' | 'live'} mode
 * @param {{ start: number, end: number }} bounds
 * @param {boolean} autoplay
 * @returns {number}
 */
export function initialPlayhead(mode, bounds, autoplay) {
  return mode === 'replay' && !autoplay ? bounds.end : bounds.start;
}

/**
 * One beat per heartbeat event, on the patient the night was working on, or on no patient (`''`) between patients;
 * and the gaps where the plug was pulled.
 * @param {readonly ViewEvent[]} events
 * @returns {{ beats: Beat[], gaps: PluggedGap[] }}
 */
export function pulses(events) {
  /** @type {Beat[]} */
  const beats = [];
  let repo = '';
  for (const e of events) {
    if (e.kind === 'patient.start') repo = str(e.repo);
    else if (e.kind === 'patient.done') repo = '';
    else if (e.kind === 'heartbeat') {
      repo = REPO_PHASE.exec(str(e.phase))?.[1] ?? repo;
      const t = timeOf(e);
      if (!Number.isNaN(t)) beats.push({ t, repo });
    }
  }
  const gaps = viewState(events).gaps.map((g) => ({ from: Date.parse(g.from), to: Date.parse(g.to), completedStepIds: g.completedStepIds, nextStepIds: g.nextStepIds }));
  return { beats, gaps };
}

/** @type {(e: ViewEvent, t: number, repo: string, kind: MarkerKind, label: string) => Marker} */
const marker = (e, t, repo, kind, label) => ({ t, repo, kind, label, clusterId: str(e.clusterId) });

/**
 * The things that stand on a patient's lane: a cause found, a Tirion fix, an accepted or rejected inspection, a draft
 * PR, a cluster that needs a person.
 * @param {readonly ViewEvent[]} events
 * @returns {Marker[]}
 */
export function markers(events) {
  /** @type {Marker[]} */
  const out = [];
  /** @type {Map<string, string>} */
  const owner = new Map();
  for (const e of events) {
    const t = timeOf(e);
    const id = str(e.clusterId);
    if (Number.isNaN(t)) continue;
    if (e.kind === 'clusters.found') {
      for (const line of strings(e.clusters)) {
        const [clusterId, cause] = line.split(' ');
        owner.set(clusterId, str(e.repo));
        out.push({ t, repo: str(e.repo), kind: 'cluster', label: CAUSE_LABELS[cause] ?? cause, clusterId });
      }
    } else if (e.kind === 'repair.fix' && e.status === 'patched') out.push(marker(e, t, owner.get(id) ?? '', 'fix', 'Tirion fix'));
    else if (e.kind === 'repair.inspect') out.push(marker(e, t, owner.get(id) ?? '', e.accepted === true ? 'accepted' : 'rejected', e.accepted === true ? 'Accepted' : `Rejected: ${strings(e.failed).join(', ') || 'no detail'}`));
    else if (e.kind === 'repair.end' && e.status === 'needs-human') out.push(marker(e, t, owner.get(id) ?? '', 'needs-person', 'Needs a person'));
    else if (e.kind === 'pr.opened') {
      const n = typeof e.number === 'number' ? e.number : 0;
      out.push({ ...marker(e, t, str(e.repo) || (owner.get(id) ?? ''), 'pr', `PR #${n}`), number: n, ...(typeof e.url === 'string' ? { url: e.url } : {}) });
    }
  }
  return out;
}

/**
 * Split evidence text so the page can paint every backslash and every drive letter (`C:`, `E:`) on its own.
 * @param {string} text
 * @returns {EvidencePart[]}
 */
export function splitEvidence(text) {
  /** @type {EvidencePart[]} */
  const parts = [];
  let at = 0;
  for (const match of text.matchAll(WINDOWS_PARTS)) {
    if (match.index > at) parts.push({ text: text.slice(at, match.index), kind: 'plain' });
    parts.push({ text: match[0], kind: match[0] === '\\' ? 'backslash' : 'drive' });
    at = match.index + match[0].length;
  }
  if (at < text.length) parts.push({ text: text.slice(at), kind: 'plain' });
  return parts;
}

/** A line is an event only if it is a JSON object with a `ts` that is a time, a numeric `seq` and a string `kind`.
 * @type {(line: string) => ViewEvent | undefined} */
const parseLine = (line) => {
  try {
    const value = JSON.parse(line);
    const ok = typeof value === 'object' && value !== null && !Array.isArray(value) && typeof value.kind === 'string' && typeof value.seq === 'number' && Number.isFinite(value.seq) && typeof value.ts === 'string' && !Number.isNaN(Date.parse(value.ts));
    return ok ? value : undefined;
  } catch {
    return undefined;
  }
};

/**
 * The events of an `events.jsonl` text, read line by line. Blank lines are not counted; any other line that is not an
 * event is skipped, and counted.
 * @param {string} text
 * @returns {{ events: ViewEvent[], skipped: number }}
 */
export function parseEventsText(text) {
  /** @type {ViewEvent[]} */
  const events = [];
  let skipped = 0;
  for (const line of text.split(/\r?\n/)) {
    if (line.trim() === '') continue;
    const event = parseLine(line);
    if (event) events.push(event);
    else skipped += 1;
  }
  return { events, skipped };
}

/**
 * The sentence shown after a file was opened: what was read, or why nothing could be.
 * @param {string} fileName
 * @param {{ events: readonly ViewEvent[], skipped: number }} parsed
 * @returns {{ ok: boolean, message: string }}
 */
export function openedMessage(fileName, parsed) {
  if (parsed.events.length === 0) return { ok: false, message: 'This file has no WinShift events. Pick runs/<date>/events.jsonl from a WinShift work folder.' };
  const start = parsed.events.find((e) => e.kind === 'night.start');
  const date = str(start?.date) || str(parsed.events[0].ts).slice(0, 10);
  const skipped = parsed.skipped > 0 ? `, ${parsed.skipped} ${parsed.skipped === 1 ? 'line' : 'lines'} skipped` : '';
  return { ok: true, message: `Opened ${fileName}: ${parsed.events.length} events, night of ${date}${skipped}` };
}
