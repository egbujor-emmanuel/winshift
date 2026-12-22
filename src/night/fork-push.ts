/**
 * Push a cluster's fix branch to OUR fork with a lease on what the fork has: journaled, and only after `assertOwnFork`
 * (it refuses the upstream repository and a fork that is not the authenticated user's). The world is looked at first
 * (`pushStep` pushes nothing when the fork already has the head), so a repeated call neither pushes nor fails.
 */
import { runSideEffects } from '../durable/journal.ts';
import { fixBranchName } from '../fix/worktree.ts';
import { assertOwnFork, loginOf, pushStep } from '../report/reporter.ts';
import { tokenFromEnv } from '../witness/github.ts';
import { parseRepoName } from '../witness/repo-name.ts';
import { forkOfPr, githubClientOf } from './fixed-comment.ts';
import type { PrRecord } from './fixed-comment.ts';
import type { PatientCtx } from './patient-steps.ts';

export interface ForkPush {
  clusterId: string;
  pr: PrRecord;
  headSha: string;
  /** `kind`, `epoch` and `tag` make the journal ids of this push (`recheck`, `head-<sha>`, `<sha>`). */
  kind: string;
  epoch: string;
  tag: string;
  /** Tests replace the push itself; `assertOwnFork` still runs first. */
  push?: typeof pushStep;
}

export async function pushToFork(ctx: PatientCtx, spec: ForkPush): Promise<void> {
  const fork = forkOfPr(spec.pr);
  if (fork === undefined) throw new Error(`the pull request ${spec.pr.url} is not on github.com: no push`);
  const { config, patient } = ctx;
  const upstream = parseRepoName(patient.upstream).fullName;
  const client = githubClientOf(ctx);
  const input = { repoDir: ctx.repoDir, branch: fixBranchName(spec.clusterId), headSha: spec.headSha, ...(config.github.pushUrl === undefined ? {} : { pushUrl: config.github.pushUrl }), token: tokenFromEnv(config.env) };
  const push = spec.push ?? pushStep;
  const receipt = await runSideEffects({
    journalDir: config.paths.journalDir,
    taskId: `${spec.kind}:${upstream}:${spec.clusterId}`,
    epochId: spec.epoch,
    repo: upstream,
    clusterId: spec.clusterId,
    idempotencyKeyFor: (stepId) => `winshift:${spec.kind}:${upstream}:${spec.clusterId}:${spec.tag}:${stepId}`,
    takeOverStepIds: ['push'],
    steps: [{ stepId: 'push', handler: async () => {
      assertOwnFork(await loginOf(client), fork, patient.upstream);
      return { result: await push(input, { fullName: fork }) };
    } }],
  });
  const failed = receipt.steps.find((step) => step.status === 'failed');
  if (failed !== undefined) throw new Error(`the push to ${fork} failed: ${failed.error ?? 'the step failed'}`);
}
