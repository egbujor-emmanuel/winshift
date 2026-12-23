import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { HEARTBEAT_MS, startHeartbeat } from '../../src/night/heartbeat.ts';
import type { RunLog } from '../../src/log/events.ts';

test('writes a heartbeat with the current phase, and stops', async () => {
  const seen: Array<Record<string, unknown>> = [];
  const log = { event: (kind: string, data: Record<string, unknown> = {}) => (seen.push({ kind, ...data }), { ts: '', seq: 0, kind }) } as RunLog;
  const beat = startHeartbeat(log, 10);
  beat.phase('widgets intake');
  assert.equal(beat.current(), 'widgets intake');
  await delay(60);
  beat.stop();
  const count = seen.length;
  assert.ok(count >= 1);
  assert.equal(seen[0]?.kind, 'heartbeat');
  assert.equal(seen.at(-1)?.phase, 'widgets intake');
  await delay(40);
  assert.equal(seen.length, count);
  assert.equal(HEARTBEAT_MS, 300_000);
});

test('a failing log does not stop the timer', async () => {
  let calls = 0;
  const beat = startHeartbeat({ event: () => { calls += 1; throw new Error('disk full'); } } as unknown as RunLog, 10);
  const deadline = Date.now() + 2_000;
  while (calls < 2 && Date.now() < deadline) await delay(10);
  beat.stop();
  assert.ok(calls >= 2, `the timer fired ${calls} time(s) after the first throw`);
});
