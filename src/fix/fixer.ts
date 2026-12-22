/**
 * The Fixer: for one cluster, run Tirion headless in a git worktree on branch `winshift/<cluster-id>`.
 *
 * The run is journaled (`winshift:<repo>:<cluster-id>:fix`) so a re-run never repeats a finished Tirion run. The
 * first attempt is its own journaled step, so its session id is on disk before the retry step reads it; a stream
 * failure or a non-zero exit with a session id is retried once in a FRESH session (resuming a large session after a
 * stream failure fails again), with the original prompt plus a handoff: the worktree's `git diff --stat`. The cut-off
 * session id stays in the retry's journal record and in `FixResult.cutOffSession`. `--resume` is used only for the
 * Inspector's feedback rounds. Every failure ends in a typed result; nothing here throws for a Tirion, git or journal
 * problem.
 */
import type { JsonValue } from '@future-agi/omega-core';
import { runSideEffects } from '../durable/journal.ts';
import type { Cluster } from '../diagnose/cluster.ts';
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
}

interface FixBase {
  clusterId: string;
  sessionId?: string;
  /** The session that was cut off and replaced by a fresh one in the retry, for the report. */
  cutOffSession?: string;
  /** Millionths of a dollar, summed over the attempts of this round. */
  costMicros: number;
}

export type FixResult =
  | (FixBase & { status: 'patched'; branch: string; headSha: string; finalText: string })
  | (FixBase & { status: 'no-change'; branch: string; finalText: string })
  | (FixBase & { status: 'quota-exhausted'; quota: Quota })
  | (FixBase & { status: 'failed'; step: string; detail: string });

function stepNames(round: number): { fix: string; resume: string } {
  const fix = round === 0 ? 'fix' : `fix-r${round}`;
  return { fix, resume: `${fix}-resume` };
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
  const names = stepNames(round);
  let receipt;
  try {
    receipt = await runSideEffects({
      journalDir: input.journalDir,
      taskId: `fix:${input.repo}:${input.sha}:${cluster.id}`,
      epochId: input.attempt === undefined || input.attempt === 0 ? `r${round}` : `r${round}a${input.attempt}`,
      ...(input.takeOver === true ? { takeOverStepIds: [names.fix, names.resume] } : {}),
      repo: input.repo,
      clusterId: cluster.id,
      steps: [
        { stepId: names.fix, handler: async () => ({ result: toJson(await run(prompt, input.resumeSession)) }) },
        {
          stepId: names.resume,
          handler: async ({ priorResults }) => {
            const cutOff = retrySession(revive(priorResults[names.fix]), input.resumeSession);
            if (cutOff === undefined) return { result: { skipped: true } };
            const original = round === 0 ? prompt : `${buildFixPrompt(cluster)}\n\n${prompt}`;
            const retried = await run(buildHandoffPrompt(original, await diffStat(input.worktreeDir)));
            return { result: toJson({ ...retried, cutOffSession: cutOff }) };
          },
        },
      ],
    });
  } catch (error) {
    return failed(cluster.id, 'journal', error instanceof Error ? error.message : String(error));
  }
  return finish(input, tree.branch, names, receipt);
}

type Receipt = Awaited<ReturnType<typeof runSideEffects>>;

/** Turn the journal receipt into the typed result; commits the worktree when the run succeeded. */
async function finish(input: FixerInput, branch: string, names: { fix: string; resume: string }, receipt: Receipt): Promise<FixResult> {
  const { cluster } = input;
  const bad = receipt.steps.find((step) => step.status === 'failed');
  if (bad !== undefined) return failed(cluster.id, bad.stepId, bad.error ?? 'the step failed');
  const first = revive(receipt.steps.find((step) => step.stepId === names.fix)?.result);
  const retry = revive(receipt.steps.find((step) => step.stepId === names.resume)?.result);
  const last = retry ?? first;
  const sessionId = retry?.kind === 'ran' && retry.result?.sessionId !== undefined ? retry.result.sessionId : first?.kind === 'ran' ? first.result?.sessionId ?? input.resumeSession : input.resumeSession;
  const cutOffSession = (receipt.steps.find((step) => step.stepId === names.resume)?.result as { cutOffSession?: unknown } | undefined)?.cutOffSession;
  const base: FixBase = {
    clusterId: cluster.id,
    costMicros: cost([first, retry]),
    ...(sessionId === undefined ? {} : { sessionId }),
    ...(typeof cutOffSession === 'string' ? { cutOffSession } : {}),
  };
  if (last === undefined) return { ...base, status: 'failed', step: names.fix, detail: 'the journal holds no usable Tirion result' };
  if (last.kind === 'ran' && last.quota !== undefined) return { ...base, status: 'quota-exhausted', quota: last.quota };
  if (!isSuccess(last) || last.kind !== 'ran' || last.result === undefined) return { ...base, status: 'failed', step: retry === undefined ? names.fix : names.resume, detail: describeFailure(last) };
  const committed = await commitWorktree(input.worktreeDir, `fix: ${cluster.cls} cluster ${cluster.id}`);
  if (!committed.ok) return { ...base, status: 'failed', step: 'commit', detail: committed.detail };
  const { finalText } = last.result;
  if (committed.headSha === (input.previousHead ?? input.sha)) return { ...base, status: 'no-change', branch, finalText };
  return { ...base, status: 'patched', branch, headSha: committed.headSha, finalText };
}
