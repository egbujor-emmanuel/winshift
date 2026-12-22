/**
 * The night loop: patients in order, each an Omega workflow on the shift runner (see `patient-flow.ts`). `startNight`
 * writes the night's manifest (stop time included) and `resumeNight` continues the latest unfinished one from its
 * checkpoints. A lock keeps two nights apart, a heartbeat shows hangs, and the loop only fails on invalid input.
 */
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { readCheckpoint } from '../durable/checkpoints.ts';
import { createRunLog } from '../log/events.ts';
import type { RunLog } from '../log/events.ts';
import { git } from '../witness/git.ts';
import { startHeartbeat } from './heartbeat.ts';
import { acquireLock } from './lock.ts';
import type { Lock } from './lock.ts';
import { latestUnfinished, readManifest, validateHours, writeManifest } from './manifest.ts';
import type { Manifest } from './manifest.ts';
import { localDate, nightPaths, patientRunId, patientSlug } from './paths.ts';
import type { NightPaths } from './paths.ts';
import { parsePatients } from './patients.ts';
import type { Patient } from './patients.ts';
import { lowDiskReason } from './disk-guard.ts';
import { runPatient } from './patient-flow.ts';
import type { PatientOutcome } from './patient-flow.ts';
import type { GithubConfig, NightConfig } from './patient-steps.ts';
import { writeReport } from '../report/write.ts';
import { runWatch } from './watch.ts';
import { STOP_FILE, watchMinutes } from './watch-state.ts';

/** Everything a test replaces; the CLI passes only `workDir`. */
export interface NightDeps {
  workDir: string;
  env?: NodeJS.ProcessEnv;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  cloneUrl?: (upstream: string) => string;
  github?: Partial<GithubConfig>;
  intake?: NightConfig['intake'];
  tirionTimeoutSeconds?: number;
  reruns?: number;
  /** How the Inspector reaches SonarQube Cloud (tests replace `fetch` and the waits). */
  sonar?: NightConfig['sonar'];
  heartbeatMs?: number;
}

export interface NightSummary {
  date: string;
  runDir: string;
  reportFile: string;
  outcomes: Record<string, PatientOutcome | 'skipped-stop-time' | 'deferred-low-disk'>;
}

const DEFAULT_INTAKE = { timeoutMs: 30 * 60_000, maxOutputBytes: 64 * 1024 * 1024 };

async function winshiftRef(): Promise<string> {
  return git(['rev-parse', 'HEAD'], { cwd: fileURLToPath(new URL('../..', import.meta.url)) });
}

async function buildConfig(paths: NightPaths, manifest: Manifest, deps: NightDeps, log: RunLog, phase: (name: string) => void): Promise<NightConfig> {
  const github = { ...deps.github, winshiftRef: deps.github?.winshiftRef ?? (await winshiftRef()) };
  return {
    paths,
    stopAt: manifest.stopAt,
    log,
    env: deps.env ?? process.env,
    clock: { now: deps.now ?? Date.now, sleep: deps.sleep ?? ((ms) => delay(ms)) },
    phase,
    cloneUrl: deps.cloneUrl ?? ((upstream) => `https://github.com/${upstream}.git`),
    github,
    intake: deps.intake ?? DEFAULT_INTAKE,
    tirionTimeoutSeconds: deps.tirionTimeoutSeconds ?? 30 * 60,
    ...(deps.reruns === undefined ? {} : { reruns: deps.reruns }),
    ...(deps.sonar === undefined ? {} : { sonar: deps.sonar }),
  };
}

function assertDistinctSlugs(patients: readonly Patient[]): void {
  const seen = new Map<string, string>();
  for (const patient of patients) {
    const slug = patientSlug(patient.upstream).toLowerCase();
    const other = seen.get(slug);
    if (other !== undefined) throw new Error(`${other} and ${patient.upstream} share the repository name ${slug}: their clones would collide`);
    seen.set(slug, patient.upstream);
  }
}

async function loop(paths: NightPaths, manifest: Manifest, deps: NightDeps, log: RunLog, lock: Lock): Promise<NightSummary> {
  const heartbeat = startHeartbeat(log, deps.heartbeatMs);
  try {
    if (lock.tookOverFrom !== undefined) log.event('lock.takeover', { stalePid: lock.tookOverFrom, lock: lock.file });
    const config = await buildConfig(paths, manifest, deps, log, heartbeat.phase);
    const outcomes: NightSummary['outcomes'] = {};
    for (const patient of manifest.patients) {
      const started = (await readCheckpoint(paths.stateDir, patientRunId(paths.date, patient.upstream))) !== undefined;
      if (!started && config.clock.now() >= manifest.stopAt) {
        log.event('patient.skipped', { repo: patient.upstream, reason: 'the stop time had passed' });
        outcomes[patient.upstream] = 'skipped-stop-time';
        continue;
      }
      const low = started ? undefined : await lowDiskReason({ env: config.env, log }, paths.patientsDir, { repo: patient.upstream });
      if (low !== undefined) {
        log.event('patient.skipped', { repo: patient.upstream, reason: low });
        outcomes[patient.upstream] = 'deferred-low-disk';
        continue;
      }
      outcomes[patient.upstream] = await runPatient(config, patient);
    }
    const reason = await runWatch(config, manifest.patients);
    if (reason === 'stop-file') log.event('night.stop_requested', { date: paths.date, file: join(paths.runDir, STOP_FILE) });
    heartbeat.phase('report');
    await writeManifest(paths, { ...manifest, status: 'finished' });
    log.event('night.end', { date: paths.date, patients: manifest.patients.length });
    const reportFile = (await writeReport(paths.runDir, paths.date)).markdown;
    return { date: paths.date, runDir: paths.runDir, reportFile, outcomes };
  } finally {
    heartbeat.stop();
    await lock.release();
  }
}

/** Start tonight's shift. Throws only for invalid input or a night that is already running or has run today. */
export async function startNight(deps: NightDeps, hours: number, patientsValue: unknown): Promise<NightSummary> {
  validateHours(hours);
  watchMinutes(deps.env ?? process.env);
  const patients = parsePatients(patientsValue);
  assertDistinctSlugs(patients);
  const now = (deps.now ?? Date.now)();
  const paths = nightPaths(deps.workDir, localDate(new Date(now)));
  const lock = await acquireLock(paths.stateDir);
  try {
    if ((await readManifest(paths)) !== undefined) throw new Error(`a night already ran on ${paths.date}: use "winshift resume" or "winshift report"`);
    const manifest: Manifest = { date: paths.date, hours, startedAt: new Date(now).toISOString(), stopAt: now + hours * 3_600_000, status: 'running', patients };
    await writeManifest(paths, manifest);
    const log = createRunLog(paths.runDir);
    log.event('night.start', { date: paths.date, hours, stopAt: new Date(manifest.stopAt).toISOString(), patients: patients.map((patient) => patient.upstream) });
    return await loop(paths, manifest, deps, log, lock);
  } catch (error) {
    await lock.release();
    throw error;
  }
}

/** Continue the latest unfinished night from its checkpoints. Throws when there is none. */
export async function resumeNight(deps: NightDeps): Promise<NightSummary> {
  watchMinutes(deps.env ?? process.env);
  const probe = nightPaths(deps.workDir, localDate(new Date((deps.now ?? Date.now)())));
  const manifest = await latestUnfinished(probe);
  if (manifest === undefined) throw new Error('no unfinished night to resume');
  const paths = nightPaths(deps.workDir, manifest.date);
  const lock = await acquireLock(paths.stateDir);
  try {
    const log = createRunLog(paths.runDir);
    log.event('resume.night', { date: paths.date, stopAt: new Date(manifest.stopAt).toISOString() });
    return await loop(paths, manifest, deps, log, lock);
  } catch (error) {
    await lock.release();
    throw error;
  }
}
