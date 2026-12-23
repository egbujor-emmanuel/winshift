import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { ViewEvent } from '../../src/view/state.js';

export const NIGHT_DIR = fileURLToPath(new URL('../../runs/night-2026-12-22/', import.meta.url));

export function loadNight(): ViewEvent[] {
  return readFileSync(`${NIGHT_DIR}events.jsonl`, 'utf8').split('\n').filter((line) => line !== '').map((line) => JSON.parse(line) as ViewEvent);
}

export function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const item of Object.values(value)) deepFreeze(item);
  }
  return value;
}

let seq = 0;
/** A synthetic event `minutes` after 2026-12-22T20:00:00Z. */
export function at(minutes: number, kind: string, fields: Record<string, unknown> = {}): ViewEvent {
  seq += 1;
  return { ts: new Date(Date.UTC(2026, 11, 22, 20, minutes)).toISOString(), seq, kind, ...fields };
}
