/** What a hung night test leaves for the CI log: the last events of the night and every call the fake Tirion got. */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FakeTirion } from '../fix/fake.ts';

const LAST_EVENTS = 40;

/** The last `count` lines of every `events.jsonl` under `<work>/runs`, each cut to 400 characters. */
export function lastEvents(work: string, count = LAST_EVENTS): string[] {
  const runs = join(work, 'runs');
  if (!existsSync(runs)) return [];
  return readdirSync(runs).flatMap((day) => {
    const file = join(runs, day, 'events.jsonl');
    if (!existsSync(file)) return [];
    return readFileSync(file, 'utf8').split('\n').filter((line) => line.trim() !== '').slice(-count).map((line) => line.slice(0, 400));
  });
}

/** A report of the night's state, for a watchdog that fires before the test's own timeout. */
export async function describeWorld(work: string, tirion: Pick<FakeTirion, 'calls'>): Promise<string> {
  const calls = await tirion.calls();
  const lines = calls.map((call, index) => `  call ${index + 1}: cwd ${call.cwd}, argv[0..1] ${JSON.stringify(call.argv.slice(0, 2))}`);
  return [`last ${LAST_EVENTS} events:`, ...lastEvents(work).map((line) => `  ${line}`), `fake Tirion calls (${calls.length}):`, ...lines].join('\n');
}

/** Print `describeWorld` to stderr after `afterMs` unless the returned function is called first. The timer never keeps the process alive. */
export function startWatchdog(work: string, tirion: Pick<FakeTirion, 'calls'>, afterMs: number, write: (text: string) => void = (text) => process.stderr.write(text)): () => void {
  const timer = setTimeout(() => {
    void describeWorld(work, tirion).then((text) => write(`watchdog: the night test is still running after ${afterMs} ms\n${text}\n`));
  }, afterMs);
  timer.unref();
  return () => clearTimeout(timer);
}
