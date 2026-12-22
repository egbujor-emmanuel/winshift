/**
 * Fix, inspect, and on a rejection send the evidence back to the Fixer by resuming its session: at most 2 rounds of
 * that, then `needs-human`. Every path ends in a recorded result. A quota refusal stops the loop at once and is its
 * own status, so the night can pause until the reset instead of calling the cluster a failure.
 */
import type { FixResult } from '../fix/fixer.ts';
import type { Quota } from '../fix/result.ts';
import type { RunLog } from '../log/events.ts';
import { findingsOf } from './inspector.ts';
import type { Inspection } from './inspector.ts';

export const MAX_FEEDBACK_ROUNDS = 2;

/** One Fixer round: round 0 starts the work, later rounds resume `resumeSession` with the findings. */
export type FixStep = (round: number, findings: readonly string[], resumeSession: string | undefined, previousHead: string | undefined) => Promise<FixResult>;
export type InspectStep = (headSha: string) => Promise<Inspection>;

export interface RepairResult {
  status: 'accepted' | 'needs-human' | 'quota-exhausted' | 'deferred';
  clusterId: string;
  /** Fixer rounds run, the first included. */
  rounds: number;
  detail: string;
  branch?: string;
  headSha?: string;
  sessionId?: string;
  quota?: Quota;
  /** Retries that ran after a rate-limit cut-off, over all rounds. */
  rateLimitRetries?: number;
  /** Every session the rate limit cut off, oldest first. */
  cutOffSessions?: string[];
  costMicros: number;
  inspections: Inspection[];
}

export async function repairCluster(clusterId: string, fix: FixStep, inspect: InspectStep, log?: RunLog): Promise<RepairResult> {
  const inspections: Inspection[] = [];
  let findings: string[] = [];
  let sessionId: string | undefined;
  let head: string | undefined;
  let branch: string | undefined;
  let costMicros = 0;
  let rateLimitRetries = 0;
  const cutOffSessions: string[] = [];
  const result = (status: RepairResult['status'], rounds: number, detail: string, extra: Partial<RepairResult> = {}): RepairResult => {
    log?.event('repair.end', { clusterId, status, rounds, detail });
    return { status, clusterId, rounds, detail, costMicros, inspections, ...(rateLimitRetries === 0 && cutOffSessions.length === 0 ? {} : { rateLimitRetries, cutOffSessions }), ...(branch === undefined ? {} : { branch }), ...(head === undefined ? {} : { headSha: head }), ...(sessionId === undefined ? {} : { sessionId }), ...extra };
  };
  for (let round = 0; round <= MAX_FEEDBACK_ROUNDS; round++) {
    const fixed = await fix(round, findings, sessionId, head);
    costMicros += fixed.costMicros;
    rateLimitRetries += fixed.rateLimitRetries ?? 0;
    cutOffSessions.push(...(fixed.cutOffSessions ?? []));
    sessionId = fixed.sessionId ?? sessionId;
    log?.event('repair.fix', { clusterId, round, status: fixed.status });
    if (fixed.status === 'quota-exhausted') return result('quota-exhausted', round + 1, fixed.quota.line, { quota: fixed.quota });
    if (fixed.status === 'deferred') return result('deferred', round + 1, fixed.detail);
    if (fixed.status === 'failed') return result('needs-human', round + 1, `the Fixer failed at ${fixed.step}: ${fixed.detail}`);
    if (fixed.status === 'no-change') return result('needs-human', round + 1, round === 0 ? 'Tirion finished without changing anything' : 'Tirion did not change anything in answer to the findings');
    head = fixed.headSha;
    branch = fixed.branch;
    const inspection = await inspect(fixed.headSha);
    inspections.push(inspection);
    log?.event('repair.inspect', { clusterId, round, accepted: inspection.accepted, failed: inspection.checks.filter((c) => c.status === 'failed').map((c) => c.name) });
    if (inspection.accepted) return result('accepted', round + 1, `accepted after ${round + 1} round(s)`);
    findings = findingsOf(inspection);
  }
  return result('needs-human', MAX_FEEDBACK_ROUNDS + 1, `still rejected after ${MAX_FEEDBACK_ROUNDS} rounds of feedback`);
}
