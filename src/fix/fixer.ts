/**
 * The Fixer: for one cluster, run Tirion headless in a git worktree on branch `winshift/<cluster-id>`.
 *
 * The run is journaled (`winshift:<repo>:<cluster-id>:fix`) so a re-run never repeats a finished Tirion run. The
 * first attempt is its own journaled step, so its session id is on disk before a retry step reads it. A non-zero exit
 * with a session id is retried once at once; a rate-limit cut-off (stream failure, 429) is retried up to 4 times, after
 * waits of 10, 10, 20 and 20 minutes through the night's clock (`./backoff.ts`), and ends `deferred` when the retries are
 * used up or a wait would pass the stop time. Every retry is a FRESH session (resuming a large session after a stream
 * failure fails again) and its own journaled step `<fix>-retry-K`, with the original prompt plus a handoff: the
 * worktree's `git diff --stat`. The cut-off session ids stay in the journal and in `FixResult.cutOffSessions`. `--resume`
 * is used only for the Inspector's feedback rounds. Every failure ends in a typed result; nothing here throws for a
 * Tirion, git or journal problem.
 */
import type { JsonValue } from '@future-agi/omega-core';
import { runSideEffects, sideEffectKey } from '../durable/journal.ts';
import type { Cluster } from '../diagnose/cluster.ts';
import { defaultBackoff, isRateLimited, waitBefore, waitForRetry } from './backoff.ts';
import type { Backoff } from './backoff.ts';
import { resolveTirionBinary } from './binary.ts';
import { buildFeedbackPrompt, buildFixPrompt, buildHandoffPrompt } from './prompt.ts';
import type { Quota } from './result.ts';
import { runAttempt } from './tirion.ts';
import type { Attempt } from './tirion.ts';
import { commitWorktree, diffStat, ensureWorktree } from './worktree.ts';

export interface FixerInput {
  /** `owner/repo` of the patient, for the journal key. */
  repo: string;
  /** A clone of the patient that holds `sha`. */
  repoDir: string;
  worktreeDir: string;
  /** The patient commit the branch starts from. */
  sha: string;
  cluster: Cluster;
  journalDir: string;
  timeoutSeconds: number;
  /** Environment for Tirion and for finding its binary; defaults to `process.env`. */
  env?: NodeJS.ProcessEnv;
  /** 0 for the first fix; n for the nth time the Inspector sent the work back. */
  round?: number;
  /** Rounds above 0: what the Inspector found. */
  findings?: readonly string[];
  /** Rounds above 0: the session to resume. */
  resumeSession?: string;
  /** The head the branch had before this round; a round that leaves it unchanged is `no-change`. Default: `sha`. */
  previousHead?: string;
  /** The night's retry count after a quota sleep: a new journal epoch, so the journaled quota refusal is not replayed. */
  attempt?: number;
  /** The caller holds the night lock, so a Tirion step left `started` by a dead process may be run again. */
  takeOver?: boolean;
  /** Runs once the worktree exists and before Tirion starts (for example to link `node_modules`). */
  prepare?: (worktreeDir: string) => Promise<void>;
  /** The clock, stop time and waits for rate-limit retries; default: the real clock, no stop time, 10/10/20/20 minutes. */
  backoff?: Backoff;
}

interface FixBase {
  clusterId: string;
  sessionId?: string;
  /** The last session that was cut off and replaced by a fresh one in a retry, for the report. */
  cutOffSession?: string;
  /** Every session that was cut off, oldest first. */
  cutOffSessions?: string[];
  /** How many retries ran after a rate-limit cut-off. */
  rateLimitRetries?: number;
  /** Millionths of a dollar, summed over the attempts of this round. */
  costMicros: number;
}

export type FixResult =
  | (FixBase & { status: 'patched'; branch: string; headSha: string; finalText: string })
  | (FixBase & { status: 'no-change'; branch: string; finalText: string })
  | (FixBase & { status: 'quota-exhausted'; quota: Quota })
  | (FixBase & { status: 'deferred'; detail: string })
  | (FixBase & { status: 'failed'; step: string; detail: string });

interface StepNames {
  fix: string;
  retries: string[];
}

function stepNames(round: number, retries: number): StepNames {
  const fix = round === 0 ? 'fix' : `fix-r${round}`;
  return { fix, retries: Array.from({ length: retries }, (_, index) => `${fix}-retry-${index + 1}`) };
}

function toJson(value: unknown): JsonValue {
  return JSON.parse(JSON.stringify(value)) as JsonValue;
}

function revive(value: unknown): Attempt | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const kind = (value as { kind?: unknown }).kind;
  return kind === 'ran' || kind === 'not-run' ? (value as Attempt) : undefined;
}

export function isSuccess(attempt: Attempt): boolean {
  if (attempt.kind !== 'ran' || attempt.result === undefined || attempt.exitCode !== 0) return false;
  const { exitClassification } = attempt.result;
  return exitClassification === undefined || exitClassification === 'success';
}

/** The session that was cut off, when this attempt is one worth retrying once (in a fresh session). */
export function retrySession(attempt: Attempt | undefined, fallback?: string): string | undefined {
  if (attempt?.kind !== 'ran' || isSuccess(attempt) || attempt.quota !== undefined) return undefined;
  const session = attempt.result?.sessionId ?? fallback;
  return attempt.streamFailed || attempt.exitCode !== 0 ? session : undefined;
}

function describeFailure(attempt: Attempt): string {
  if (attempt.kind === 'not-run') return attempt.detail;
  if (attempt.result === undefined) return `exit ${attempt.exitCode}: ${attempt.parseDetail ?? 'no result'}; stderr: ${attempt.stderrTail}`;
  const { exitClassification, outcomeStatus } = attempt.result;
  return `exit ${attempt.exitCode}, classification ${exitClassification ?? '?'}, outcome ${outcomeStatus ?? '?'}; stderr: ${attempt.stderrTail}`;
}

function cost(attempts: readonly (Attempt | undefined)[]): number {
  return attempts.reduce((sum, attempt) => sum + (attempt?.kind === 'ran' ? (attempt.result?.costMicros ?? 0) : 0), 0);
}

function failed(clusterId: string, step: string, detail: string, extra: Partial<FixBase> = {}): FixResult {
  return { status: 'failed', clusterId, step, detail, costMicros: 0, ...extra };
}

async function safely(run: () => Promise<Attempt>): Promise<Attempt> {
  try {
    return await run();
  } catch (error) {
    return { kind: 'not-run', detail: `the Tirion run threw: ${error instanceof Error ? error.message : String(error)}` };
  }
}

export async function runFixer(input: FixerInput): Promise<FixResult> {
  const { cluster } = input;
  const round = input.round ?? 0;
  const env = input.env ?? process.env;
  if (round > 0 && (input.resumeSession === undefined || (input.findings ?? []).length === 0)) {
    return failed(cluster.id, 'input', 'a feedback round needs the session to resume and the findings');
  }
  const binary = await resolveTirionBinary(env);
  if (!binary.ok) return failed(cluster.id, 'binary', binary.detail);
  const tree = await ensureWorktree(input.repoDir, input.worktreeDir, cluster.id, input.sha);
  if (!tree.ok) return failed(cluster.id, 'worktree', tree.detail);
  try {
    await input.prepare?.(input.worktreeDir);
  } catch (error) {
    return failed(cluster.id, 'prepare', error instanceof Error ? error.message : String(error));
  }
  const prompt = round === 0 ? buildFixPrompt(cluster) : buildFeedbackPrompt(round, input.findings ?? []);
  const run = (text: string, resume?: string): Promise<Attempt> =>
    safely(() => runAttempt({ binary: binary.path, cwd: input.worktreeDir, prompt: text, timeoutSeconds: input.timeoutSeconds, env, ...(resume === undefined ? {} : { resume }) }));
  const backoff = input.backoff ?? defaultBackoff();
  const names = stepNames(round, backoff.waitsMs.length);
  const original = round === 0 ? prompt : `${buildFixPrompt(cluster)}\n\n${prompt}`;
  const retryStep = (index: number) => ({
    stepId: names.retries[index] as string,
    handler: async ({ priorResults }: { priorResults: Record<string, unknown> }) => {
      const previous = revive(priorResults[index === 0 ? names.fix : (names.retries[index - 1] as string)]);
      const cutOff = retrySession(previous, input.resumeSession);
      const limited = isRateLimited(previous);
      if (previous === undefined || (index === 0 ? cutOff === undefined && !limited : !limited)) return { result: { skipped: true } };
      const cutOffSession = cutOff ?? (previous.kind === 'ran' ? previous.result?.sessionId : undefined);
      const waited = await waitForRetry(waitBefore(index + 1, previous, backoff) ?? 0, backoff);
      if (!waited) return { result: toJson({ deferred: true, ...(cutOffSession === undefined ? {} : { cutOffSession }) }) };
      const retried = await run(buildHandoffPrompt(original, await diffStat(input.worktreeDir)));
      return { result: toJson({ ...retried, ...(cutOffSession === undefined ? {} : { cutOffSession }) }) };
    },
  });
  let receipt;
  try {
    receipt = await runSideEffects({
      journalDir: input.journalDir,
      taskId: `fix:${input.repo}:${input.sha}:${cluster.id}`,
      epochId: input.attempt === undefined || input.attempt === 0 ? `r${round}` : `r${round}a${input.attempt}`,
      ...(input.takeOver === true ? { takeOverStepIds: [names.fix, ...names.retries] } : {}),
      ...(input.attempt === undefined || input.attempt === 0 ? {} : { idempotencyKeyFor: (stepId: string) => sideEffectKey(input.repo, cluster.id, `${stepId}-a${input.attempt}`) }),
      repo: input.repo,
      clusterId: cluster.id,
      steps: [
        { stepId: names.fix, handler: async () => ({ result: toJson(await run(prompt, input.resumeSession)) }) },
        ...names.retries.map((_, index) => retryStep(index)),
      ],
    });
  } catch (error) {
    return failed(cluster.id, 'journal', error instanceof Error ? error.message : String(error));
  }
  return finish(input, tree.branch, names, receipt);
}

type Receipt = Awaited<ReturnType<typeof runSideEffects>>;

/** Turn the journal receipt into the typed result; commits the worktree when the run succeeded. */
function sessionOf(attempt: Attempt | undefined): string | undefined {
  return attempt?.kind === 'ran' ? attempt.result?.sessionId : undefined;
}

async function finish(input: FixerInput, branch: string, names: StepNames, receipt: Receipt): Promise<FixResult> {
  const { cluster } = input;
  const bad = receipt.steps.find((step) => step.status === 'failed');
  if (bad !== undefined) return failed(cluster.id, bad.stepId, bad.error ?? 'the step failed');
  const raw = (stepId: string): unknown => receipt.steps.find((step) => step.stepId === stepId)?.result;
  const first = revive(raw(names.fix));
  const retried = names.retries.flatMap((stepId) => {
    const attempt = revive(raw(stepId));
    return attempt === undefined ? [] : [{ stepId, attempt }];
  });
  const attempts = [first, ...retried.map((item) => item.attempt)];
  const last = attempts.at(-1);
  const lastRetry = retried.at(-1);
  const sessionId = [...attempts].reverse().map(sessionOf).find((id) => id !== undefined) ?? input.resumeSession;
  const cutOffSessions = names.retries.flatMap((stepId) => {
    const id = (raw(stepId) as { cutOffSession?: unknown } | undefined)?.cutOffSession;
    return typeof id === 'string' ? [id] : [];
  });
  const limited = isRateLimited(last);
  if (limited && sessionOf(last) !== undefined && !cutOffSessions.includes(sessionOf(last) as string)) cutOffSessions.push(sessionOf(last) as string);
  const base: FixBase = {
    clusterId: cluster.id,
    costMicros: cost(attempts),
    ...(sessionId === undefined ? {} : { sessionId }),
    ...(cutOffSessions.length === 0 ? {} : { cutOffSession: cutOffSessions.at(-1) as string, cutOffSessions }),
    ...(retried.length === 0 ? {} : { rateLimitRetries: retried.filter((item) => isRateLimited(attempts[attempts.indexOf(item.attempt) - 1])).length }),
  };
  if (last === undefined) return { ...base, status: 'failed', step: names.fix, detail: 'the journal holds no usable Tirion result' };
  if (last.kind === 'ran' && last.quota !== undefined) return { ...base, status: 'quota-exhausted', quota: last.quota };
  if (limited) return { ...base, status: 'deferred', detail: `rate-limited, retry next night (${base.rateLimitRetries ?? 0} rate-limit retries)` };
  if (!isSuccess(last) || last.kind !== 'ran' || last.result === undefined) return { ...base, status: 'failed', step: lastRetry?.stepId ?? names.fix, detail: describeFailure(last) };
  const committed = await commitWorktree(input.worktreeDir, `fix: ${cluster.cls} cluster ${cluster.id}`);
  if (!committed.ok) return { ...base, status: 'failed', step: 'commit', detail: committed.detail };
  const { finalText } = last.result;
  if (committed.headSha === (input.previousHead ?? input.sha)) return { ...base, status: 'no-change', branch, finalText };
  return { ...base, status: 'patched', branch, headSha: committed.headSha, finalText };
}
