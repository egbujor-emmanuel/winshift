/** Follow a file that another process appends to: every complete line, from the start, then each new one. */
import { open, stat } from 'node:fs/promises';
import { StringDecoder } from 'node:string_decoder';
import { errorCode } from '../durable/atomic-file.ts';

const CHUNK_BYTES = 1024 * 1024;
const MAX_PENDING_CHARS = 16 * 1024 * 1024;

export interface Follower {
  stop(): void;
}

export interface FollowOptions {
  /** How often the size is checked, 500 ms by default. */
  pollMs?: number;
  /** Told about a read that failed; the follower keeps trying. */
  onError?: (error: unknown) => void;
}

async function sizeOf(file: string): Promise<number | undefined> {
  try {
    return (await stat(file)).size;
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return undefined;
    throw error;
  }
}

async function readRange(file: string, from: number, to: number): Promise<Buffer> {
  const handle = await open(file, 'r');
  try {
    const buffer = Buffer.alloc(to - from);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, from);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

/** Split off the complete lines; the text after the last newline waits for the rest of its line. */
export function takeLines(pending: string, chunk: string): { lines: string[]; rest: string } {
  const parts = `${pending}${chunk}`.split('\n');
  const rest = parts.pop() ?? '';
  const lines = parts.map((line) => (line.endsWith('\r') ? line.slice(0, -1) : line)).filter((line) => line.trim() !== '');
  return { lines, rest: rest.length > MAX_PENDING_CHARS ? '' : rest };
}

/**
 * Calls `onLine` for each complete line of `file`. The file may not exist yet and may be written while it is read;
 * a half-written last line is held back until its newline arrives.
 */
export function followLines(file: string, onLine: (line: string) => void, options: FollowOptions = {}): Follower {
  const pollMs = options.pollMs ?? 500;
  let decoder = new StringDecoder('utf8');
  let offset = 0;
  let pending = '';
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;

  async function readNew(): Promise<void> {
    const size = await sizeOf(file);
    if (size === undefined) return;
    if (size < offset) {
      offset = 0;
      pending = '';
      decoder = new StringDecoder('utf8');
    }
    while (offset < size && !stopped) {
      const end = Math.min(size, offset + CHUNK_BYTES);
      const bytes = await readRange(file, offset, end);
      if (bytes.length === 0) return;
      offset += bytes.length;
      const taken = takeLines(pending, decoder.write(bytes));
      pending = taken.rest;
      if (!stopped) taken.lines.forEach(onLine);
    }
  }

  async function tick(): Promise<void> {
    try {
      await readNew();
    } catch (error) {
      options.onError?.(error);
    }
    if (!stopped) timer = setTimeout(() => void tick(), pollMs);
  }

  void tick();
  return {
    stop(): void {
      stopped = true;
      clearTimeout(timer);
    },
  };
}
