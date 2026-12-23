/** Export `runs/<date>/` to another folder with the profile and temp paths redacted, verified, and a hash manifest. */
import { existsSync } from 'node:fs';
import { mkdir, readdir, rm, stat } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { assertDate } from '../night/paths.ts';
import { createLeakDetector, createRedactor } from '../util/redact.ts';
import type { Redactor, RedactorOptions } from '../util/redact.ts';
import { writeStaticView } from '../view/static.ts';
import { copyRedacted, listFiles } from './copy.ts';
import { MANIFEST_NAME, sha256File, writeManifest } from './manifest.ts';
import type { ManifestEntry } from './manifest.ts';
import { verifyClean } from './verify.ts';

const VIEW_FILE = 'view.html';

export interface ExportOptions {
  workDir: string;
  date: string;
  out: string;
  /** Profile and temp directories to redact; this machine's by default. */
  redaction?: RedactorOptions;
  /** Replaces the redactor used while copying text (tests inject a broken one). */
  redactor?: Redactor;
}

export interface ExportResult {
  out: string;
  files: number;
}

function norm(path: string): string {
  const full = resolve(path);
  return process.platform === 'win32' ? full.toLowerCase() : full;
}

function isInside(parent: string, child: string): boolean {
  const rel = relative(norm(parent), norm(child));
  return rel === '' || (rel.split(sep)[0] !== '..' && !isAbsolute(rel));
}

async function emptyOrMissing(dir: string): Promise<boolean> {
  if (!existsSync(dir)) return true;
  if (!(await stat(dir)).isDirectory()) throw new Error(`${dir} exists and is not a folder`);
  return (await readdir(dir)).length === 0;
}

async function checkPaths(source: string, runsDir: string, out: string): Promise<void> {
  if (!existsSync(source) || !(await stat(source)).isDirectory()) throw new Error(`there is no run folder at ${source}`);
  if (isInside(runsDir, out)) throw new Error(`--out ${out} is inside ${runsDir}; pick a folder outside runs/`);
  if (!(await emptyOrMissing(out))) throw new Error(`--out ${out} is not empty; pick a new or empty folder`);
}

async function clearFolder(dir: string): Promise<void> {
  for (const name of await readdir(dir)) await rm(join(dir, name), { recursive: true, force: true });
}

async function copyAll(source: string, out: string, redactor: Redactor): Promise<string[]> {
  const files = await listFiles(source);
  if (files.includes(MANIFEST_NAME)) throw new Error(`the run folder already holds ${MANIFEST_NAME}`);
  for (const file of files) await copyRedacted(join(source, file), join(out, file), redactor);
  return files;
}

/** A file the export generates (the board page) has no original: its hash is listed on both sides. */
async function manifestEntries(source: string, out: string, files: readonly string[]): Promise<ManifestEntry[]> {
  const entries: ManifestEntry[] = [];
  for (const file of files) {
    const exportedSha256 = await sha256File(join(out, file));
    const originalSha256 = existsSync(join(source, file)) ? await sha256File(join(source, file)) : exportedSha256;
    entries.push({ file, originalSha256, exportedSha256 });
  }
  return entries;
}

/** Write `view.html`, the replayable board of the exported events, and add it to the file list when the run has events to show. */
async function addView(out: string, files: readonly string[]): Promise<string[]> {
  if (!files.includes('events.jsonl')) return [...files];
  const count = await writeStaticView(join(out, 'events.jsonl'), join(out, VIEW_FILE));
  return count === 0 || files.includes(VIEW_FILE) ? [...files] : [...files, VIEW_FILE];
}

export async function exportRun(options: ExportOptions): Promise<ExportResult> {
  assertDate(options.date);
  const runsDir = join(options.workDir, 'runs');
  const source = join(runsDir, options.date);
  const out = resolve(options.workDir, options.out);
  await checkPaths(source, runsDir, out);
  const redactor = options.redactor ?? createRedactor(options.redaction);
  const scanner = { leaks: createLeakDetector(options.redaction), redact: createRedactor(options.redaction) };
  await mkdir(out, { recursive: true });
  try {
    const files = await addView(out, await copyAll(source, out, redactor));
    await verifyClean(out, files, scanner);
    await writeManifest(out, options.date, await manifestEntries(source, out, files));
    return { out, files: files.length };
  } catch (error) {
    await clearFolder(out);
    throw error;
  }
}
