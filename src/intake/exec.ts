/**
 * Run a RunnerCommand with `execFile` and an argument array (never a shell),
 * with a timeout and an output limit. A runner that crashes, hangs or floods
 * its output is a typed outcome, not a thrown error. On timeout or overflow
 * the whole process tree is killed: on Windows `node --test` leaves its
 * child processes holding file handles otherwise.
 */
import { execFile } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { join } from 'node:path';
import type { RunnerCommand } from './command.ts';

export type ExecOutcome =
  | { kind: 'exited'; exitCode: number; stdout: string; stderr: string; durationMs: number }
  | { kind: 'killed'; exitCode: number | null; stdout: string; stderr: string; durationMs: number }
  | { kind: 'timeout'; stdout: string; stderr: string; durationMs: number }
  | { kind: 'output-too-large'; stdout: string; stderr: string; durationMs: number }
  | { kind: 'spawn-failed'; detail: string; durationMs: number };

/** Credentials never reach the code under test. */
const SECRET_VARIABLES = ['GEMINI_API_KEY', 'NVIDIA_API_KEY', 'SONAR_TOKEN', 'GITHUB_TOKEN', 'GH_TOKEN', 'GITHUB_PAT'];

/**
 * The environment for the runner: no secrets, no colour, CI mode so no watch mode, and no
 * NODE_TEST_CONTEXT (set inside a `node --test` child, it would make a nested `node --test` emit its
 * machine protocol instead of TAP).
 */
export function runnerEnvironment(base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...base };
  for (const name of [...SECRET_VARIABLES, 'NODE_TEST_CONTEXT', 'FORCE_COLOR']) delete env[name];
  env.CI = '1';
  env.NO_COLOR = '1';
  return env;
}

/** Resolved taskkill.exe path for Windows, or the bare name elsewhere. */
export function resolveTaskkill(): string {
  if (process.platform !== 'win32') return 'taskkill';
  const systemRoot = process.env.SystemRoot ?? 'C:\\Windows';
  return join(systemRoot, 'System32', 'taskkill.exe');
}

function killTree(child: ChildProcess): void {
  const pid = child.pid;
  if (process.platform === 'win32' && pid !== undefined) {
    execFile(resolveTaskkill(), ['/pid', String(pid), '/T', '/F'], { windowsHide: true }, () => {
      child.kill();
    });
    return;
  }
  child.kill('SIGKILL');
}

interface Failure {
  code?: unknown;
  message: string;
}

/** What `execProcess` needs; a RunnerCommand satisfies it. */
export interface ProcessSpec {
  file: string;
  args: readonly string[];
  cwd: string;
  timeoutMs: number;
  maxOutputBytes: number;
}

export function runCommand(command: RunnerCommand): Promise<ExecOutcome> {
  return execProcess(command, { ...runnerEnvironment(), ...command.env });
}

/** Run any program with an argument array and the given (complete) environment; the outcome is typed, never thrown. */
export function execProcess(command: ProcessSpec, environment: NodeJS.ProcessEnv): Promise<ExecOutcome> {
  const started = performance.now();
  return new Promise((resolvePromise) => {
    let timedOut = false;
    const child = execFile(
      command.file,
      [...command.args],
      { cwd: command.cwd, env: environment, maxBuffer: command.maxOutputBytes, windowsHide: true, encoding: 'utf8' },
      (error: Failure | null, stdout: string, stderr: string) => {
        clearTimeout(timer);
        const durationMs = performance.now() - started;
        if (timedOut) return resolvePromise({ kind: 'timeout', stdout, stderr, durationMs });
        if (error === null) return resolvePromise({ kind: 'exited', exitCode: 0, stdout, stderr, durationMs });
        if (error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
          killTree(child);
          return resolvePromise({ kind: 'output-too-large', stdout, stderr, durationMs });
        }
        if (typeof error.code === 'number') return resolvePromise({ kind: 'exited', exitCode: error.code, stdout, stderr, durationMs });
        if (child.pid === undefined) return resolvePromise({ kind: 'spawn-failed', detail: error.message, durationMs });
        return resolvePromise({ kind: 'killed', exitCode: child.exitCode, stdout, stderr, durationMs });
      },
    );
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child);
    }, command.timeoutMs);
  });
}
