/**
 * The work of the seven agents as spans on the night's time axis, and the hand-offs between them.
 * Plain ES module JavaScript with JSDoc types. Pure: it reads events, never the clock.
 *
 * @typedef {{ kind: string, ts?: string, seq?: number, [field: string]: unknown }} ViewEvent
 * @typedef {'Intake' | 'Flaky rerun' | 'Diagnostician' | 'Linux witness' | 'Fixer' | 'Inspector' | 'Reporter'} AgentName
 * @typedef {{ agent: AgentName, repo: string, clusterId?: string, start: number, end: number, status: 'done' | 'failed' | 'accepted' | 'rejected', label: string, detail: string, attempt?: number, runId?: number, prNumber?: number, url?: string }} Span
 * @typedef {{ from: number, to: number }} Handoff
 */

/** The crew in the order of the night. @type {readonly AgentName[]} */
export const AGENTS = ['Intake', 'Flaky rerun', 'Diagnostician', 'Linux witness', 'Fixer', 'Inspector', 'Reporter'];

const number = new Intl.NumberFormat('en-US');
const CHAIN = ['Intake', 'Flaky rerun', 'Diagnostician', 'Linux witness'];

/** @type {(v: unknown) => string} */
const str = (v) => (typeof v === 'string' ? v : '');
/** @type {(v: unknown) => number} */
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
/** @type {(v: unknown) => string[]} */
const strings = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []);
/** @type {(id: string) => string} */
const short = (id) => id.slice(0, 6);
/** @type {(count: number, one: string, many: string) => string} */
const plural = (count, one, many) => `${number.format(count)} ${count === 1 ? one : many}`;

/**
 * What the pass over the events remembers.
 * @typedef {{ spans: Span[], starts: Map<string, number>, stage: Map<string, number>, owner: Map<string, string>, fixes: Map<string, number>, fixAt: Map<string, number>, acceptedAt: Map<string, number>, watchAt: Map<number, number>, cursor: number }} Pass
 * @typedef {(p: Pass, e: ViewEvent, t: number) => void} SpanHandler
 */

/** A span of a patient's pipeline: from where the last stage ended to this event.
 * @type {(p: Pass, e: ViewEvent, t: number, agent: AgentName, status: Span['status'], detail: string) => Span} */
const stageSpan = (p, e, t, agent, status, detail) => {
  const repo = str(e.repo);
  const span = { agent, repo, start: Math.min(p.stage.get(repo) ?? t, t), end: t, status, label: agent, detail };
  p.spans.push(span);
  p.stage.set(repo, t);
  return span;
};

/** @type {Record<string, SpanHandler>} */
const HANDLERS = {
  'patient.start': (p, e, t) => { p.starts.set(str(e.repo), t); p.stage.set(str(e.repo), t); },
  'prepare.done': (p, e, t) => { if (!p.starts.has(str(e.repo))) { p.starts.set(str(e.repo), t); p.stage.set(str(e.repo), t); } },
  'intake.done': (p, e, t) => {
    stageSpan(p, e, t, 'Intake', e.status === 'completed' ? 'done' : 'failed', `${number.format(num(e.total))} tests, ${number.format(num(e.failed))} failed`);
  },
  'flaky.done': (p, e, t) => {
    stageSpan(p, e, t, 'Flaky rerun', 'done', `${number.format(num(e.deterministic))} failed again, ${number.format(num(e.flaky))} flaky`);
  },
  'clusters.found': (p, e, t) => {
    for (const line of strings(e.clusters)) p.owner.set(line.split(' ')[0], str(e.repo));
    stageSpan(p, e, t, 'Diagnostician', 'done', plural(num(e.count), 'cause', 'causes'));
  },
  'witness.done': (p, e, t) => {
    const span = stageSpan(p, e, t, 'Linux witness', e.conclusion === 'success' ? 'done' : 'failed', `${number.format(num(e.windowsOnly))} pass on Linux: Windows-only`);
    if (typeof e.runId === 'number') span.runId = e.runId;
    p.cursor = t;
  },
  'repair.fix': (p, e, t) => {
    const id = str(e.clusterId);
    const attempt = (p.fixes.get(id) ?? 0) + 1;
    p.fixes.set(id, attempt);
    p.fixAt.set(id, t);
    p.spans.push({ agent: 'Fixer', repo: p.owner.get(id) ?? '', clusterId: id, start: Math.min(p.cursor || t, t), end: t, status: e.status === 'failed' ? 'failed' : 'done', label: `Fix ${short(id)}`, detail: str(e.status) || 'finished', attempt });
    p.cursor = t;
  },
  'repair.inspect': (p, e, t) => {
    const id = str(e.clusterId);
    const accepted = e.accepted === true;
    const failed = strings(e.failed);
    if (accepted) p.acceptedAt.set(id, t);
    p.spans.push({ agent: 'Inspector', repo: p.owner.get(id) ?? '', clusterId: id, start: Math.min(p.fixAt.get(id) ?? t, t), end: t, status: accepted ? 'accepted' : 'rejected', label: `Inspect ${short(id)}`, detail: accepted ? 'accepted' : `rejected: ${failed.join(', ') || 'no detail'}`, attempt: p.fixes.get(id) ?? 1 });
    p.cursor = t;
  },
  'repair.end': (p, _e, t) => { p.cursor = t; },
  'cluster.result': (p, _e, t) => { p.cursor = t; },
  'watch.round': (p, e, t) => { p.watchAt.set(num(e.round), t); p.cursor = t; },
  'watch.round_done': (p, e, t) => {
    const round = num(e.round);
    p.spans.push({ agent: 'Reporter', repo: '', start: Math.min(p.watchAt.get(round) ?? t, t), end: t, status: 'done', label: `watch round ${round}`, detail: `${num(e.retried)} retried, ${num(e.accepted)} accepted, ${num(e.opened)} opened` });
  },
  'pr.opened': (p, e, t) => {
    const id = str(e.clusterId);
    const n = num(e.number);
    /** @type {Span} */
    const span = { agent: 'Reporter', repo: str(e.repo) || (p.owner.get(id) ?? ''), clusterId: id, start: Math.min(p.acceptedAt.get(id) ?? t, t), end: t, status: 'done', label: `PR #${n}`, detail: `draft PR #${n}`, prNumber: n };
    if (typeof e.url === 'string') span.url = e.url;
    p.spans.push(span);
  },
};

/**
 * The spans of the seven agents, in the order their work ended. A span exists once both of its events have happened.
 * @param {readonly ViewEvent[]} events events in `seq` order
 * @returns {Span[]}
 */
export function agentSpans(events) {
  /** @type {Pass} */
  const pass = { spans: [], starts: new Map(), stage: new Map(), owner: new Map(), fixes: new Map(), fixAt: new Map(), acceptedAt: new Map(), watchAt: new Map(), cursor: 0 };
  for (const e of events) {
    const t = Date.parse(str(e.ts));
    if (Number.isNaN(t) || !Object.hasOwn(HANDLERS, e.kind)) continue;
    HANDLERS[e.kind](pass, e, t);
  }
  return pass.spans;
}

/**
 * The hand-offs between consecutive agents on the same patient or cluster, as indexes into `spans`.
 * Intake to Flaky to Diagnostician to Witness on a patient; the Witness to a cluster's first Fixer; then Fixer, Inspector,
 * the next Fixer after a rejection, and the Reporter on a cluster. A retry by the same agent is not a hand-off.
 * @param {readonly Span[]} spans
 * @returns {Handoff[]}
 */
export function handoffs(spans) {
  /** @type {Handoff[]} */
  const out = [];
  /** @type {Map<string, number>} */
  const chainLast = new Map();
  /** @type {Map<string, number>} */
  const clusterLast = new Map();
  spans.forEach((span, index) => {
    const id = span.clusterId;
    if (span.repo !== '' && CHAIN.includes(span.agent)) {
      const before = chainLast.get(span.repo);
      if (before !== undefined && CHAIN.indexOf(spans[before].agent) === CHAIN.indexOf(span.agent) - 1) out.push({ from: before, to: index });
      chainLast.set(span.repo, index);
    }
    if (id === undefined) return;
    const before = clusterLast.get(id) ?? (span.agent === 'Fixer' ? chainLast.get(span.repo) : undefined);
    if (before !== undefined && spans[before].agent !== span.agent) out.push({ from: before, to: index });
    clusterLast.set(id, index);
  });
  return out;
}
