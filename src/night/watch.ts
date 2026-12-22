/**
 * The watch phase: after the first pass over all patients the night keeps its shift until the stop time (or a `STOP`
 * file in the run folder). Each round retries what was deferred (`watch-retry.ts`), then sleeps until the next round.
 * The round is written to the night's watch store when it starts and every patient phase of it is stored when it
 * finishes, so a night killed in the middle of a round resumes in the same round and repeats no side effect.
 */
import type { RunLog } from '../log/events.ts';
import { patientCtx } from './patient-flow.ts';
import type { NightConfig } from './patient-steps.ts';
import type { Patient } from './patients.ts';
import { recoverPatient } from './watch-recover.ts';
import { retryDeferred } from './watch-retry.ts';
import { onceInRound, sleepWatching, stopReason, watchMinutes, watchStore } from './watch-state.ts';
import { watchUpstream } from './watch-upstream.ts';
import type { RoundRecord, StopReason } from './watch-state.ts';

type Counts = Record<string, number>;

async function patientRound(config: NightConfig, patient: Patient, round: number, counts: Counts): Promise<void> {
  const ctx = patientCtx(config, patient);
  const recovery = await onceInRound(ctx.store, `watch-${round}-recovered`, () => recoverPatient(ctx, round));
  counts.recovered = (counts.recovered ?? 0) + (recovery.recovered ? 1 : 0);
  counts.opened = (counts.opened ?? 0) + recovery.opened;
  const retry = await onceInRound(ctx.store, `watch-${round}-retry`, () => retryDeferred(ctx, round));
  counts.retried = (counts.retried ?? 0) + retry.retried.length;
  counts.accepted = (counts.accepted ?? 0) + retry.accepted.length;
  counts.opened = (counts.opened ?? 0) + retry.opened.length;
  const upstream = await onceInRound(ctx.store, `watch-${round}-upstream`, () => watchUpstream(ctx, round));
  counts.newFailures = (counts.newFailures ?? 0) + upstream.newFailures;
  counts.fixedUpstream = (counts.fixedUpstream ?? 0) + upstream.fixedUpstream;
  counts.opened = (counts.opened ?? 0) + upstream.opened;
  counts.rechecked = (counts.rechecked ?? 0) + upstream.rechecked;
}

async function roundWork(config: NightConfig, patients: readonly Patient[], round: number): Promise<Counts> {
  const counts: Counts = { recovered: 0, retried: 0, accepted: 0, opened: 0, newFailures: 0, fixedUpstream: 0, rechecked: 0 };
  for (const patient of patients) {
    try {
      await patientRound(config, patient, round, counts);
    } catch (error) {
      config.log.event('step.failed', { repo: patient.upstream, step: 'watch', round, error: error instanceof Error ? error.message : String(error) });
    }
  }
  return counts;
}

function startRound(log: RunLog, round: number, now: number, minutes: number): RoundRecord {
  const record: RoundRecord = { startedAt: now, nextAt: now + minutes * 60_000, done: false };
  log.event('watch.round', { round, startedAt: new Date(record.startedAt).toISOString(), nextAt: new Date(record.nextAt).toISOString() });
  return record;
}

/** Keep the shift until the stop time or the stop file; returns why it ended. */
export async function runWatch(config: NightConfig, patients: readonly Patient[]): Promise<StopReason> {
  const { paths, log, clock } = config;
  const store = watchStore(paths);
  const minutes = watchMinutes(config.env);
  for (let round = 1; ; round++) {
    let record = await store.read<RoundRecord>(`round-${round}`);
    if (record === undefined) {
      const reason = stopReason(paths, config.stopAt, clock);
      if (reason !== undefined) return reason;
      record = startRound(log, round, clock.now(), minutes);
      await store.write(`round-${round}`, record);
    }
    if (!record.done) {
      config.phase(`watch round ${round}`);
      const counts = await roundWork(config, patients, round);
      log.event('watch.round_done', { round, ...counts });
      record = { ...record, done: true, counts };
      await store.write(`round-${round}`, record);
    }
    config.phase(`watch sleep until ${new Date(record.nextAt).toISOString()}`);
    const reason = await sleepWatching(record.nextAt, paths, config.stopAt, clock);
    if (reason !== undefined) return reason;
  }
}
