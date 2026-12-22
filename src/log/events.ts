import { appendFileSync, closeSync, fstatSync, mkdirSync, openSync, readSync } from 'node:fs';
import { join } from 'node:path';
import { redactDeep, redactProfile } from '../util/redact.ts';
import type { Redactor } from '../util/redact.ts';

const SECRET_KEY = /key|token|secret|password/i;
const KIND = /^[A-Za-z0-9_.:-]+$/;
const RESERVED = new Set(['ts', 'seq', 'kind']);
const TAIL_BYTES = 64 * 1024;
const MAX_DEPTH = 8;
const MAX_SUMMARY = 200;

export type EventData = Readonly<Record<string, unknown>>;
export type LogRecord = { ts: string; seq: number; kind: string } & Record<string, unknown>;

export interface RunLog {
  event(kind: string, data?: EventData): LogRecord;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Copy `value` without any field whose name looks like a secret, at every depth. */
export function redact(value: unknown, depth = 0): unknown {
  if (depth > MAX_DEPTH) {
    return '[truncated]';
  }
  if (value instanceof Error) {
    return { name: value.name, message: value.message };
  }
  if (typeof value === 'bigint') {
    return value.toString();
  }
  if (Array.isArray(value)) {
    return value.map((item) => redact(item, depth + 1));
  }
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const [name, item] of Object.entries(value)) {
      if (!SECRET_KEY.test(name)) {
        out[name] = redact(item, depth + 1);
      }
    }
    return out;
  }
  return value;
}

function formatValue(value: unknown): string | undefined {
  if (value === null) {
    return 'null';
  }
  if (Array.isArray(value)) {
    const parts = value.map(formatValue).filter((part): part is string => part !== undefined);
    return `[${parts.join(',')}]`;
  }
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  return undefined;
}

/** A one-line `key=value` summary of the scalar fields. */
export function summarize(data: Record<string, unknown>): string {
  const parts: string[] = [];
  for (const [name, value] of Object.entries(data)) {
    const text = formatValue(value);
    if (text !== undefined) {
      parts.push(`${name}=${text}`);
    }
  }
  const line = parts.join(' ').replace(/\s+/g, ' ').trim();
  return line.length > MAX_SUMMARY ? `${line.slice(0, MAX_SUMMARY - 3)}...` : line;
}

function readTail(file: string): { text: string; partialHead: boolean } | undefined {
  let fd: number;
  try {
    fd = openSync(file, 'r');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return undefined;
    }
    throw error;
  }
  try {
    const { size } = fstatSync(fd);
    const length = Math.min(size, TAIL_BYTES);
    const buffer = Buffer.alloc(length);
    readSync(fd, buffer, 0, length, size - length);
    return { text: buffer.toString('utf8'), partialHead: size > length };
  } finally {
    closeSync(fd);
  }
}

function seqOf(line: string): number | undefined {
  try {
    const parsed: unknown = JSON.parse(line);
    const seq = isPlainObject(parsed) ? parsed.seq : undefined;
    return typeof seq === 'number' && Number.isSafeInteger(seq) && seq >= 0 ? seq : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Read the last complete line of the events file. A torn final line left by a kill is skipped, and a
 * missing newline is repaired so the next append starts on a fresh line.
 */
function openEventsFile(file: string): number {
  const tail = readTail(file);
  if (tail === undefined || tail.text.length === 0) {
    return 0;
  }
  if (!tail.text.endsWith('\n')) {
    appendFileSync(file, '\n');
  }
  const lines = tail.text.split('\n');
  for (let index = lines.length - 1; index >= (tail.partialHead ? 1 : 0); index -= 1) {
    const seq = seqOf(lines[index] ?? '');
    if (seq !== undefined) {
      return seq;
    }
  }
  return 0;
}

function repairNewline(file: string): void {
  const tail = readTail(file);
  if (tail !== undefined && tail.text.length > 0 && !tail.text.endsWith('\n')) {
    appendFileSync(file, '\n');
  }
}

/**
 * An append-only run log: `night.log` for people, `events.jsonl` for machines. Writes are synchronous,
 * `seq` keeps counting after a restart, fields that look like secrets are never written, and the user's profile and
 * temp directories are replaced by `<HOME>` and `<TMP>` in every string, in both files.
 */
export function createRunLog(runDir: string, redactText: Redactor = redactProfile): RunLog {
  mkdirSync(runDir, { recursive: true });
  const eventsFile = join(runDir, 'events.jsonl');
  const nightFile = join(runDir, 'night.log');
  let seq = openEventsFile(eventsFile);
  repairNewline(nightFile);
  return {
    event(kind: string, data: EventData = {}): LogRecord {
      if (!KIND.test(kind)) {
        throw new Error(`invalid event kind ${JSON.stringify(kind)}: use letters, digits and . _ : -`);
      }
      const clean = redactDeep(redact(data), redactText) as Record<string, unknown>;
      for (const name of RESERVED) {
        delete clean[name];
      }
      seq += 1;
      const record: LogRecord = { ts: new Date().toISOString(), seq, kind, ...clean };
      appendFileSync(eventsFile, `${JSON.stringify(record)}\n`);
      appendFileSync(nightFile, `${`${record.ts} ${kind} ${summarize(clean)}`.trimEnd()}\n`);
      return record;
    },
  };
}
