/** One headless Tirion invocation: the arguments, the run, and what came back. A crash or a hang is a typed attempt. */
import { execProcess } from '../intake/exec.ts';
import type { ExecOutcome } from '../intake/exec.ts';
import { launchSpec } from './binary.ts';
import { hasStreamFailure, parseQuota, parseTirionResult } from './result.ts';
import type { Quota, TirionResult } from './result.ts';

/** Credentials the code under repair must not see; Tirion's own provider keys stay. */
const WITHHELD = ['SONAR_TOKEN', 'GITHUB_TOKEN', 'GH_TOKEN', 'GITHUB_PAT'];
const OUTPUT_LIMIT = 32 * 1024 * 1024;
/** Seconds the process may take beyond Tirion's own `--timeout`, before it is killed. */
const GRACE_SECONDS = 60;

export interface AttemptInput {
  binary: string;
  cwd: string;
  prompt: string;
  /** Resume this session instead of starting one. */
  resume?: string;
  timeoutSeconds: number;
  env?: NodeJS.ProcessEnv;
}

export type Attempt =
  | { kind: 'ran'; exitCode: number; result?: TirionResult; parseDetail?: string; quota?: Quota; streamFailed: boolean; stderrTail: string }
  | { kind: 'not-run'; detail: string };

export function tirionArguments(input: Pick<AttemptInput, 'prompt' | 'resume' | 'timeoutSeconds'>): string[] {
  return [
    ...(input.resume === undefined ? [] : ['--resume', input.resume]),
    '--prompt',
    input.prompt,
    '--format',
    'result-json',
    '--access',
    'workspace',
    '--prompt-permission-mode',
    'auto-approve-ask',
    '--timeout',
    String(input.timeoutSeconds),
  ];
}

function environment(base: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...base, NO_COLOR: '1' };
  for (const name of WITHHELD) delete env[name];
  return env;
}

function settle(outcome: Exclude<ExecOutcome, { kind: 'spawn-failed' | 'timeout' | 'output-too-large' }>): Attempt {
  const parsed = parseTirionResult(outcome.stdout);
  const quota = parseQuota(outcome.stderr);
  const exitCode = outcome.exitCode ?? -1;
  return {
    kind: 'ran',
    exitCode,
    ...(parsed.ok ? { result: parsed.result } : { parseDetail: parsed.detail }),
    ...(quota === undefined ? {} : { quota }),
    streamFailed: hasStreamFailure(outcome.stderr),
    stderrTail: outcome.stderr.slice(-500),
  };
}

export async function runAttempt(input: AttemptInput): Promise<Attempt> {
  const { file, prefix } = launchSpec(input.binary);
  const spec = { file, args: [...prefix, ...tirionArguments(input)], cwd: input.cwd, timeoutMs: (input.timeoutSeconds + GRACE_SECONDS) * 1000, maxOutputBytes: OUTPUT_LIMIT };
  const outcome = await execProcess(spec, environment(input.env ?? process.env));
  if (outcome.kind === 'spawn-failed') return { kind: 'not-run', detail: `Tirion could not be started: ${outcome.detail}` };
  if (outcome.kind === 'timeout') return { kind: 'not-run', detail: `Tirion was killed after ${input.timeoutSeconds + GRACE_SECONDS} s` };
  if (outcome.kind === 'output-too-large') return { kind: 'not-run', detail: 'Tirion printed more than 32 MiB' };
  return settle(outcome);
}
