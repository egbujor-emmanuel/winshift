/** A scripted fake Tirion for tests: a plan file, a call log, and the environment that points the Fixer at it. */
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface FakeStep {
  write?: Record<string, string>;
  stderr?: string;
  result?: Record<string, unknown>;
  stdout?: string;
  exit?: number;
}

export interface FakeTirion {
  env: NodeJS.ProcessEnv;
  calls(): Promise<{ argv: string[]; cwd: string; secrets: string[] }[]>;
  cleanup(): Promise<void>;
}

const SCRIPT = fileURLToPath(new URL('../fixtures/fake-tirion.mjs', import.meta.url));

/** The exact line Tirion prints on stderr when the plan is used up. */
export const QUOTA_LINE = 'quota exhausted; resets in 1h 6m (2026-12-21 20:10)';

export function okResult(sessionId: string, text = 'done'): Record<string, unknown> {
  return { schema_version: 1, session_id: sessionId, outcome: { status: 'completed' }, exit_code: 0, exit_classification: 'success', final_text: text, usage: { turn: { estimated_usd_micros: 1500 } } };
}

export function failResult(sessionId: string | undefined, exitCode = 1): Record<string, unknown> {
  return { schema_version: 1, ...(sessionId === undefined ? {} : { session_id: sessionId }), outcome: { status: 'failed' }, exit_code: exitCode, exit_classification: 'provider_error', final_text: '', usage: { turn: { estimated_usd_micros: 500 } } };
}

export async function fakeTirion(steps: FakeStep[]): Promise<FakeTirion> {
  const dir = await mkdtemp(join(tmpdir(), 'winshift-faketirion-'));
  const plan = join(dir, 'plan.json');
  const log = join(dir, 'calls.jsonl');
  await writeFile(plan, JSON.stringify({ steps }));
  return {
    env: { ...process.env, WINSHIFT_TIRION: SCRIPT, FAKE_TIRION_PLAN: plan, FAKE_TIRION_LOG: log },
    async calls() {
      try {
        return (await readFile(log, 'utf8')).split('\n').filter(Boolean).map((line) => JSON.parse(line) as { argv: string[]; cwd: string; secrets: string[] });
      } catch {
        return [];
      }
    },
    cleanup: () => rm(dir, { recursive: true, force: true }),
  };
}
