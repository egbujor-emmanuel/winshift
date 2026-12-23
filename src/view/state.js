/**
 * The state behind `winshift view`: a pure reducer over the records of a run's events.jsonl.
 * Plain ES module JavaScript with JSDoc types, so the browser loads this file as it is. It never reads the clock.
 *
 * @typedef {{ kind: string, ts?: string, seq?: number, [field: string]: unknown }} ViewEvent
 * @typedef {{ number: number, url: string, draft: boolean, created: boolean }} Pr
 * @typedef {{ id: string, cls: string, evidence: string, testCount: number, tests: string[], fixes: Array<{ round: number, status: string }>, inspections: Array<{ round: number, accepted: boolean, failed: string[] }>, pr?: Pr, costMicros?: number, outcome: 'accepted' | 'needs-person' | 'working' }} Cluster
 * @typedef {{ repo: string, sha?: string, tests: { total: number, passed: number, failed: number, skipped: number }, flaky: { deterministic: number, flaky: number }, witness: { runId: number | null, conclusion: string | null, windowsOnly: number, failsEverywhere: number, notRunOnLinux: number }, clusters: Cluster[], prs: Array<Pr & { clusterId: string }> }} Patient
 * @typedef {{ date: string, startedAt: string, stopAt: string, endedAt?: string, hours: number, stopDeclared: boolean }} Night
 * @typedef {{ from: string, to: string, resumedAt: string, completedStepIds: string[], nextStepIds: string[], checkpoints: Array<{ workflowRunId: string, completedStepIds: string[], nextStepIds: string[] }> }} Gap
 * @typedef {'intake' | 'flaky' | 'diagnose' | 'witness' | 'fix' | 'inspect' | 'report' | 'watch' | 'idle' | 'stopped' | 'done'} StationName
 * @typedef {{ tests: number, failed: number, windowsOnly: number, clusters: number, accepted: number, needsPerson: number, prs: number, costMicros?: number }} Totals
 * @typedef {{ night: Night | null, heartbeats: Array<{ ts: string, phase: string }>, gaps: Gap[], station: { name: StationName, repo: string | null }, patients: Patient[], watch: Array<{ round: number, accepted: number, opened: number, retried: number, newFailures: number, fixedUpstream: number }>, log: Array<{ ts: string, seq: number, kind: string, text: string }>, totals: Totals, lastTs: string, gapOpen: boolean }} State
 * @typedef {(s: State, e: ViewEvent) => void} Handler
 */

const HOUR_MS = 3_600_000;
const LOG_LIMIT = 200;
const MAX_TEXT = 240;
const SKIP_FIELDS = new Set(['ts', 'seq', 'kind']);

/** @type {(v: unknown, fallback?: string) => string} */
const text = (v, fallback = '?') => (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' ? String(v) : fallback);
/** @type {(v: unknown) => number} */
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
/** @type {(v: unknown) => string[]} */
const strings = (v) => (Array.isArray(v) ? v.map((x) => text(x, '')).filter((x) => x !== '') : []);
/** @type {(v: string) => string} */
const clip = (v) => (v.length > MAX_TEXT ? `${v.slice(0, MAX_TEXT - 3)}...` : v);
const t = text;

/** One plain sentence per event kind. Event text comes from other people's repos: it is shown as text, never as HTML.
 * @type {Record<string, (e: ViewEvent) => string>} */
const SENTENCES = {
  'night.start': (e) => `Night ${t(e.date)} started: ${t(e.hours)} hours, ${strings(e.patients).length} patients.`, 'night.end': (e) => `Night ${t(e.date)} ended.`,
  'night.stop_requested': () => 'A stop was requested: the night is winding down.',
  'patient.start': (e) => `${t(e.repo)}: the shift ${e.resumed === true ? 'resumes' : 'starts'}.`,
  'patient.done': (e) => `${t(e.repo)}: done, ${t(e.prsOpened, '0')} draft PRs opened, ${t(e.prsFailed, '0')} failed.`,
  'patient.skipped': (e) => `${t(e.repo)}: skipped, ${t(e.reason)}.`,
  'shift.start': (e) => `The patient workflow starts (${t(e.workflowRunId)}).`,
  'prepare.done': (e) => `${t(e.repo)}: cloned at ${t(e.sha).slice(0, 7)}, ${e.installed === true ? 'dependencies installed' : 'not installed'}.`,
  'prepare.partial_clone_removed': (e) => `${t(e.repo)}: a half-finished clone was removed.`, 'intake.done': (e) => `${t(e.repo)}: the Windows run ${t(e.status)}: ${t(e.total, '0')} tests, ${t(e.passed, '0')} passed, ${t(e.failed, '0')} failed, ${t(e.skipped, '0')} skipped.`,
  'intake.byproducts_excluded': (e) => `${t(e.repo)}: ${t(e.count, '0')} test by-products were left out of the changes.`,
  'install.unlocked': (e) => `${t(e.repo)}: installed from the registry without a lockfile.`,
  'flaky.done': (e) => `${t(e.repo)}: ${t(e.failures, '0')} failures rerun: ${t(e.deterministic, '0')} deterministic, ${t(e.flaky, '0')} flaky ${strings(e.flakyTests).slice(0, 3).join('; ')}`.trim(),
  'clusters.found': (e) => `${t(e.repo)}: ${t(e.count, '0')} clusters found.`,
  'witness.done': (e) => `${t(e.repo)}: Linux witness ${t(e.conclusion)}: ${t(e.windowsOnly, '0')} Windows-only, ${t(e.failsEverywhere, '0')} fail everywhere, ${t(e.notRunOnLinux, '0')} not run on Linux.`,
  'repair.fix': (e) => `Cluster ${t(e.clusterId)}: fix round ${t(e.round, '0')} ${t(e.status)}.`,
  'repair.inspect': (e) => `Cluster ${t(e.clusterId)}: inspection round ${t(e.round, '0')} ${e.accepted === true ? 'accepted' : `rejected (${strings(e.failed).join(', ') || 'no detail'})`}.`,
  'repair.end': (e) => `Cluster ${t(e.clusterId)}: repair ended ${t(e.status)} after ${t(e.rounds, '0')} rounds.`,
  'cluster.result': (e) => `Cluster ${t(e.clusterId)} (${t(e.cls)}) ${t(e.status)}: ${t(e.evidence, '')} ${strings(e.tests).slice(0, 1).join('')}`.trim(),
  'cluster.fixed_upstream': (e) => `Cluster ${t(e.clusterId)} was fixed upstream.`, 'pr.opened': (e) => `${t(e.repo)}: draft PR #${t(e.number)} ${e.created === true ? 'created' : 'found'} for cluster ${t(e.clusterId)}.`,
  'pr.conflict': (e) => `${t(e.repo)}: the PR for cluster ${t(e.clusterId)} conflicts with upstream.`, 'pr.rechecked': (e) => `${t(e.repo)}: the PR for cluster ${t(e.clusterId)} was rechecked, ${t(e.status)}.`,
  'pr.tidied': (e) => `${t(e.repo)}: PR #${t(e.number)} was tidied.`,
  'sonar.gate': (e) => `SonarQube quality gate ${t(e.status)} for cluster ${t(e.clusterId)}.`,
  'step.done': (e) => `${t(e.repo)}: step ${t(e.step)} is done.`, 'step.failed': (e) => `${t(e.repo)}: step ${t(e.step)} failed: ${t(e.error)}`,
  'step.replayed': (e) => `${t(e.repo)}: step ${t(e.step)} was replayed from its checkpoint.`,
  heartbeat: (e) => `Still working: ${t(e.phase)}.`,
  'quota.sleep': (e) => `Out of quota: waiting for cluster ${t(e.clusterId)}${typeof e.sleepUntil === 'string' ? ` until ${e.sleepUntil}` : ''}.`,
  'net.retry': (e) => `${t(e.repo)}: ${t(e.command)} hit a network error, retry ${t(e.attempt)} in ${t(e.waitSeconds)} s.`,
  'disk.low': (e) => `Low disk space: ${t(e.freeGb)} GB free, ${t(e.minFreeGb)} GB needed.`, 'lock.takeover': (e) => `Took over the lock of a process that is gone (${t(e.stalePid)}).`,
  'resume.night': () => 'The night was resumed after an interruption.', 'resume.already_finished': () => 'A workflow had already finished; nothing to resume.',
  'resume.from_checkpoint': (e) => `Resumed from a checkpoint: ${strings(e.completedStepIds).join(', ') || 'no steps'} done, next ${strings(e.nextStepIds).join(', ') || 'none'}.`,
  'watch.round': (e) => `Watch round ${t(e.round)} starts.`,
  'watch.round_done': (e) => `Watch round ${t(e.round)} done: ${t(e.retried, '0')} retried, ${t(e.accepted, '0')} accepted, ${t(e.opened, '0')} PRs opened, ${t(e.newFailures, '0')} new failures, ${t(e.fixedUpstream, '0')} fixed upstream.`,
  'watch.retry': (e) => `${t(e.repo)}: cluster ${t(e.clusterId)} retried in round ${t(e.round)}, ${t(e.status)}.`,
  'watch.unchanged': (e) => `${t(e.repo)}: ${t(e.count, '0')} failures unchanged.`, 'watch.new_failures': (e) => `${t(e.repo)}: ${t(e.count, '0')} new failures upstream.`,
  'watch.fixed_upstream': (e) => `${t(e.repo)}: ${t(e.count, '0')} failures fixed upstream.`,
  'watch.patient_recovered': (e) => `${t(e.repo)}: recovered in round ${t(e.round)}, ${t(e.windowsOnly, '0')} Windows-only clusters.`,
  'watch.patient_still_failing': (e) => `${t(e.repo)}: still failing at step ${t(e.step)}: ${t(e.error)}`,
  'workflow.started': () => 'A workflow started.', 'workflow.finished': () => 'A workflow finished.',
  'workflow.superstep.started': (e) => `Workflow superstep ${t(e.superstep)} started.`,
  'workflow.step.started': (e) => `Workflow step ${t(e.nodeId)} started.`, 'workflow.step.finished': (e) => `Workflow step ${t(e.nodeId)} finished.`,
  'workflow.checkpointed': (e) => `Checkpoint saved after ${strings(e.completedStepIds).join(', ') || 'no steps'}.`,
};

/** A short plain sentence for one event; an unknown kind falls back to its name and scalar fields.
 * @type {(event: ViewEvent) => string} */
export function describe(event) {
  const kind = text(event.kind, 'event');
  if (Object.hasOwn(SENTENCES, kind)) return clip(SENTENCES[kind](event));
  const fields = Object.entries(event).filter(([k, v]) => !SKIP_FIELDS.has(k) && text(v, '') !== '').map(([k, v]) => `${k}=${text(v)}`);
  return clip([kind, ...fields].join(' '));
}

/** @type {() => State} */
export function initialState() {
  return {
    night: null, heartbeats: [], gaps: [], station: { name: 'idle', repo: null }, patients: [], watch: [], log: [],
    totals: { tests: 0, failed: 0, windowsOnly: 0, clusters: 0, accepted: 0, needsPerson: 0, prs: 0 }, lastTs: '', gapOpen: false,
  };
}

/** An empty repo means the patient the night works on now. @type {(s: State, repo: string) => Patient | undefined} */
const patientOf = (s, repo) => {
  if (repo === '') return s.patients.at(-1);
  const known = s.patients.find((p) => p.repo === repo);
  if (known) return known;
  /** @type {Patient} */
  const fresh = { repo, tests: { total: 0, passed: 0, failed: 0, skipped: 0 }, flaky: { deterministic: 0, flaky: 0 }, witness: { runId: null, conclusion: null, windowsOnly: 0, failsEverywhere: 0, notRunOnLinux: 0 }, clusters: [], prs: [] };
  s.patients.push(fresh);
  return fresh;
};

/** @type {(p: Patient, id: string) => Cluster} */
const clusterIn = (p, id) => {
  const known = p.clusters.find((c) => c.id === id);
  if (known) return known;
  /** @type {Cluster} */
  const fresh = { id, cls: '', evidence: '', testCount: 0, tests: [], fixes: [], inspections: [], outcome: 'working' };
  p.clusters.push(fresh);
  return fresh;
};

/** `c-1b0c18325fa1 SHORT_PATH <HOME> (7 tests)`: the id, the class, the evidence and the count. Linear, no backtracking.
 * @type {(line: string) => { id: string, cls: string, evidence: string, testCount: number } | undefined} */
const parseClusterLine = (line) => {
  const open = line.lastIndexOf(' (');
  const tail = /^ \((\d+) tests?\)$/.exec(line.slice(open));
  const first = line.indexOf(' ');
  const second = line.indexOf(' ', first + 1);
  if (open < 0 || !tail || first < 1 || second < 0 || second > open) return undefined;
  return { id: line.slice(0, first), cls: line.slice(first + 1, second), evidence: line.slice(second + 1, open), testCount: Number(tail[1]) };
};

/** A stop request sticks until the night ends. @type {(s: State, name: StationName, repo?: string | null) => void} */
const setStation = (s, name, repo = s.station.repo) => {
  if (s.station.name !== 'stopped' || name === 'done') s.station = { name, repo };
};

/** Run `apply` on the event's patient, then move the crew to `name`. @type {(name: StationName, apply: (p: Patient, e: ViewEvent) => void) => Handler} */
const stage = (name, apply) => (s, e) => {
  const p = patientOf(s, text(e.repo, ''));
  if (!p) return;
  apply(p, e);
  setStation(s, name, p.repo);
};

/** Events for a cluster carry its id and sometimes the repo; the patient is found from the id otherwise.
 * @type {(fn: (c: Cluster, p: Patient, e: ViewEvent, s: State) => void) => Handler} */
const onCluster = (fn) => (s, e) => {
  const id = text(e.clusterId, '');
  const repo = text(e.repo, '');
  const owner = (repo === '' ? s.patients.find((p) => p.clusters.some((c) => c.id === id)) : patientOf(s, repo)) ?? s.patients.at(-1);
  if (owner && id !== '') fn(clusterIn(owner, id), owner, e, s);
};

/** @type {(ts: string, hours: number) => string} */
const addHours = (ts, hours) => {
  const at = new Date(Date.parse(ts) + hours * HOUR_MS);
  return hours > 0 && !Number.isNaN(at.getTime()) ? at.toISOString() : '';
};

/** @type {Handler} */
const nightStart = (s, e) => {
  const startedAt = text(e.ts, '');
  const hours = num(e.hours);
  const declared = typeof e.stopAt === 'string' ? e.stopAt : addHours(startedAt, hours);
  s.night = { date: text(e.date, ''), startedAt, stopAt: declared || startedAt, hours, stopDeclared: declared !== '' };
};

/** @type {Handler} */
const nightEnd = (s, e) => {
  const ts = text(e.ts, '');
  s.night ??= { date: text(e.date, ''), startedAt: ts, stopAt: ts, hours: 0, stopDeclared: false };
  s.night.endedAt = ts;
  setStation(s, 'done', null);
};

/** The plug was pulled: the gap runs from the last event before to the resume. Heartbeats come every 5 minutes, so silence alone is no gap.
 * @type {Handler} */
const resumeNight = (s, e) => {
  const ts = text(e.ts, '');
  if (s.lastTs !== '') {
    s.gaps.push({ from: s.lastTs, to: ts, resumedAt: ts, completedStepIds: [], nextStepIds: [], checkpoints: [] });
    s.gapOpen = true;
  }
  s.station = { name: 'idle', repo: null };
};

/** The checkpoints after a resume, up to the next heartbeat. The first one names the steps for the sentence.
 * @type {Handler} */
const fromCheckpoint = (s, e) => {
  const gap = s.gaps.at(-1);
  if (!s.gapOpen || !gap) return;
  const checkpoint = { workflowRunId: text(e.workflowRunId, ''), completedStepIds: strings(e.completedStepIds), nextStepIds: strings(e.nextStepIds) };
  if (gap.checkpoints.length === 0) Object.assign(gap, { completedStepIds: checkpoint.completedStepIds, nextStepIds: checkpoint.nextStepIds });
  gap.checkpoints.push(checkpoint);
};

const REPO_PHASE = /^([^\s/]+\/[^\s/]+) (intake|prepare)$/;

/** A heartbeat's phase text only refines a station nobody has named yet.
 * @type {Handler} */
const heartbeat = (s, e) => {
  const phase = text(e.phase, '');
  s.heartbeats.push({ ts: text(e.ts, ''), phase });
  s.gapOpen = false;
  if (s.station.name !== 'idle') return;
  const repo = REPO_PHASE.exec(phase);
  if (repo) setStation(s, 'intake', repo[1]);
  else if (phase === 'report') setStation(s, 'report', null);
  else if (phase.startsWith('watch')) setStation(s, 'watch', null);
  else if (phase.startsWith('cluster ')) setStation(s, 'fix', s.patients.find((p) => p.clusters.some((c) => c.id === phase.slice(8)))?.repo ?? null);
};

/** @type {Record<string, Handler>} */
const HANDLERS = {
  'night.start': nightStart,
  'night.end': nightEnd,
  'night.stop_requested': (s) => setStation(s, 'stopped', null),
  'resume.night': resumeNight,
  'resume.from_checkpoint': fromCheckpoint,
  heartbeat,
  'patient.start': stage('intake', () => undefined),
  'prepare.done': stage('intake', (p, e) => { if (typeof e.sha === 'string') p.sha = e.sha; }),
  'intake.done': stage('flaky', (p, e) => { p.tests = { total: num(e.total), passed: num(e.passed), failed: num(e.failed), skipped: num(e.skipped) }; }),
  'flaky.done': stage('diagnose', (p, e) => { p.flaky = { deterministic: num(e.deterministic), flaky: num(e.flaky) }; }),
  'clusters.found': stage('witness', (p, e) => {
    for (const line of strings(e.clusters)) {
      const { id, ...found } = parseClusterLine(line) ?? { id: '' };
      if (id !== '') Object.assign(clusterIn(p, id), found);
    }
  }),
  'witness.done': stage('fix', (p, e) => {
    p.witness = { runId: typeof e.runId === 'number' ? e.runId : null, conclusion: typeof e.conclusion === 'string' ? e.conclusion : null, windowsOnly: num(e.windowsOnly), failsEverywhere: num(e.failsEverywhere), notRunOnLinux: num(e.notRunOnLinux) };
  }),
  'repair.fix': onCluster((c, p, e, s) => { c.fixes.push({ round: num(e.round), status: text(e.status) }); setStation(s, 'inspect', p.repo); }),
  'repair.inspect': onCluster((c, p, e, s) => {
    const accepted = e.accepted === true;
    c.inspections.push({ round: num(e.round), accepted, failed: strings(e.failed) });
    const untouched = p.clusters.some((x) => x.fixes.length === 0 && x.inspections.length === 0);
    setStation(s, accepted && !untouched ? 'report' : 'fix', p.repo);
  }),
  'cluster.result': onCluster((c, p, e) => {
    c.cls = text(e.cls, c.cls);
    c.evidence = text(e.evidence, c.evidence);
    const tests = strings(e.tests);
    if (tests.length > 0) Object.assign(c, { tests, testCount: c.testCount || tests.length });
    if (typeof e.costMicros === 'number' && Number.isFinite(e.costMicros)) c.costMicros = e.costMicros;
  }),
  'pr.opened': onCluster((c, p, e, s) => {
    c.pr = { number: num(e.number), url: text(e.url, ''), draft: e.draft === true, created: e.created === true };
    const at = p.prs.findIndex((x) => x.number === num(e.number));
    p.prs.splice(at < 0 ? p.prs.length : at, at < 0 ? 0 : 1, { ...c.pr, clusterId: c.id });
    setStation(s, 'report', p.repo);
  }),
  'patient.done': (s) => setStation(s, 'idle', null), 'watch.round': (s) => setStation(s, 'watch', null),
  'watch.round_done': (s, e) => {
    const entry = { round: num(e.round), accepted: num(e.accepted), opened: num(e.opened), retried: num(e.retried), newFailures: num(e.newFailures), fixedUpstream: num(e.fixedUpstream) };
    const at = s.watch.findIndex((x) => x.round === entry.round);
    s.watch.splice(at < 0 ? s.watch.length : at, at < 0 ? 0 : 1, entry);
    setStation(s, 'idle', null);
  },
};

/** Accepted needs an accepted inspection and a PR; a cluster still open when the night ends needs a person.
 * @type {(c: Cluster, ended: boolean) => Cluster['outcome']} */
const outcomeOf = (c, ended) => (c.pr && c.inspections.some((i) => i.accepted) ? 'accepted' : ended ? 'needs-person' : 'working');

/** @type {(s: State) => Totals} */
const totalsOf = (s) => {
  const clusters = s.patients.flatMap((p) => p.clusters);
  const sum = (/** @type {number[]} */ list) => list.reduce((a, b) => a + b, 0);
  const count = (/** @type {Cluster['outcome']} */ outcome) => clusters.filter((c) => c.outcome === outcome).length;
  const totals = { tests: sum(s.patients.map((p) => p.tests.total)), failed: sum(s.patients.map((p) => p.tests.failed)), windowsOnly: sum(s.patients.map((p) => p.witness.windowsOnly)), clusters: clusters.length, accepted: count('accepted'), needsPerson: count('needs-person'), prs: sum(s.patients.map((p) => p.prs.length)) };
  const costs = clusters.flatMap((c) => (c.costMicros === undefined ? [] : [c.costMicros]));
  return costs.length > 0 ? { ...totals, costMicros: sum(costs) } : totals;
};

/** @type {(v: unknown) => v is ViewEvent} */
const isEvent = (v) => typeof v === 'object' && v !== null && 'kind' in v && typeof v.kind === 'string';

/** Apply one event. The input state is never changed; a record that is not an event is ignored.
 * @type {(state: State, event: ViewEvent) => State} */
export function reduce(state, event) {
  if (!isEvent(event)) return state;
  const s = structuredClone(state);
  if (Object.hasOwn(HANDLERS, event.kind)) HANDLERS[event.kind](s, event);
  const ts = text(event.ts, '');
  if (ts !== '') s.lastTs = ts;
  if (s.night && !s.night.stopDeclared) s.night.stopAt = s.lastTs;
  for (const c of s.patients.flatMap((p) => p.clusters)) c.outcome = outcomeOf(c, s.night?.endedAt !== undefined);
  s.totals = totalsOf(s);
  s.log.push({ ts, seq: num(event.seq), kind: event.kind, text: describe(event) });
  if (s.log.length > LOG_LIMIT) s.log.splice(0, s.log.length - LOG_LIMIT);
  return s;
}

/** The state of a whole night from its events in `seq` order.
 * @type {(events: readonly ViewEvent[]) => State} */
export function viewState(events) {
  return events.reduce((state, event) => reduce(state, event), initialState());
}
