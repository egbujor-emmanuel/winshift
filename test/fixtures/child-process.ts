import { execFile } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const CHILD_SCRIPT = join(dirname(fileURLToPath(import.meta.url)), 'shift-child.ts');

export interface ChildExit {
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
}

export interface RunningChild {
  child: ChildProcess;
  exited: Promise<ChildExit>;
}

export interface EffectLine {
  step: string;
  pid: number;
}

/** Start `shift-child.ts` with `execFile` and an argument array. */
export function startShiftChild(
  mode: 'start' | 'resume',
  root: string,
  workflowRunId: string,
  env: Record<string, string> = {},
): RunningChild {
  const childEnv: NodeJS.ProcessEnv = { ...process.env, ...env };
  if (env.WINSHIFT_TEST_HANG_IN === undefined) {
    delete childEnv.WINSHIFT_TEST_HANG_IN;
  }
  let child!: ChildProcess;
  const exited = new Promise<ChildExit>((resolve) => {
    child = execFile(
      process.execPath,
      [CHILD_SCRIPT, mode, root, workflowRunId],
      { env: childEnv, windowsHide: true, maxBuffer: 10 * 1024 * 1024 },
      (error, stdout, stderr) => {
        const failure = error as (Error & { code?: number | string; signal?: NodeJS.Signals }) | null;
        resolve({
          code: failure === null ? 0 : typeof failure.code === 'number' ? failure.code : null,
          signal: failure?.signal ?? null,
          stdout,
          stderr,
        });
      },
    );
  });
  return { child, exited };
}

export function readJsonLines<T>(file: string): T[] {
  if (!existsSync(file)) {
    return [];
  }
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line) as T);
}

/** Poll `effects.jsonl` until `step` appears, or give up after `timeoutMs`. */
export async function waitForEffect(effectsFile: string, step: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (readJsonLines<EffectLine>(effectsFile).some((line) => line.step === step)) {
      return;
    }
    await delay(50);
  }
  throw new Error(`step ${step} never appeared in ${effectsFile} within ${timeoutMs} ms`);
}
