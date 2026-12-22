/** `state/nights/<date>.json`: what a night is about, so `winshift resume` can continue it with the same stop time. */
import { mkdir, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { errorCode, writeJsonAtomic } from '../durable/atomic-file.ts';
import { assertDate } from './paths.ts';
import type { NightPaths } from './paths.ts';
import { parsePatients } from './patients.ts';
import type { Patient } from './patients.ts';
import { compareCodeUnits } from '../util/compare.ts';

export interface Manifest {
  date: string;
  hours: number;
  startedAt: string;
  /** Epoch milliseconds: no new cluster starts after this. */
  stopAt: number;
  status: 'running' | 'finished';
  patients: Patient[];
}

function dir(paths: NightPaths): string {
  return join(paths.stateDir, 'nights');
}

export function manifestPath(paths: NightPaths): string {
  return join(dir(paths), `${paths.date}.json`);
}

export function validateHours(hours: unknown): number {
  if (typeof hours !== 'number' || !Number.isFinite(hours) || hours <= 0 || hours > 24) {
    throw new Error('--hours must be a number above 0 and at most 24');
  }
  return hours;
}

function parseManifest(text: string, file: string): Manifest {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new Error(`${file} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
  const record = value as Partial<Manifest> | null;
  if (typeof record !== 'object' || record === null || typeof record.date !== 'string' || typeof record.startedAt !== 'string') {
    throw new Error(`${file} is not a night manifest`);
  }
  assertDate(record.date);
  if (typeof record.stopAt !== 'number' || !Number.isFinite(record.stopAt)) throw new Error(`${file}: stopAt must be a number`);
  if (record.status !== 'running' && record.status !== 'finished') throw new Error(`${file}: status must be running or finished`);
  return { date: record.date, hours: validateHours(record.hours), startedAt: record.startedAt, stopAt: record.stopAt, status: record.status, patients: parsePatients(record.patients, `${file} patients`) };
}

export async function readManifest(paths: NightPaths): Promise<Manifest | undefined> {
  const file = manifestPath(paths);
  try {
    return parseManifest(await readFile(file, 'utf8'), file);
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return undefined;
    throw error;
  }
}

export async function writeManifest(paths: NightPaths, manifest: Manifest): Promise<void> {
  await mkdir(dir(paths), { recursive: true });
  await writeJsonAtomic(manifestPath(paths), manifest);
}

/** The newest night whose manifest says `running`, or `undefined`. */
export async function latestUnfinished(paths: NightPaths): Promise<Manifest | undefined> {
  let names: string[];
  try {
    names = await readdir(dir(paths));
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return undefined;
    throw error;
  }
  const dates = names.filter((name) => /^\d{4}-\d{2}-\d{2}\.json$/.test(name)).map((name) => name.slice(0, 10)).sort(compareCodeUnits).reverse();
  for (const date of dates) {
    const found = await readManifest({ ...paths, date });
    if (found?.status === 'running') return found;
  }
  return undefined;
}
