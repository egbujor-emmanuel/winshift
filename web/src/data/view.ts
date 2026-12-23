/** One door to the plain JavaScript that node:test covers: src/view/state.js, timeline.js, spans.js and format.js. */
export { describe, viewState } from '../../../src/view/state.js';
export type { Cluster, Patient, State, ViewEvent } from '../../../src/view/state.js';
export { AGENTS, CAUSE_LABELS, agentSpans, checkStates, checkpoints, formatClock, formatDuration, gapSentences, handoffs, initialPlayhead, markers, morningSentence, nightBounds, openedMessage, parseEventsText, pulses, splitEvidence, stateAt } from '../../../src/view/timeline.js';
export type { Beat, Checkpoints, EvidencePart, Marker, MarkerKind, PluggedGap } from '../../../src/view/timeline.js';
export type { AgentName, Handoff, Span } from '../../../src/view/spans.js';
export type { CheckState, CheckStatus } from '../../../src/view/checks.js';
