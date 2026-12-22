/**
 * Wait for the witness workflow run on a branch and commit, then read the results artifact out of its zip. The
 * wait polls with backoff up to a deadline; every failure is a typed result.
 */
import type { ApiError, ApiResult, GithubClient } from './github.ts';
import { parseRepoName } from './repo-name.ts';
import { parseWitnessFile } from './result.ts';
import type { WitnessFile } from './result.ts';
import { WITNESS_ARTIFACT_NAME, WITNESS_WORKFLOW_PATH } from './workflow.ts';
import { readZipEntry, ZipError } from './zip.ts';

export interface AwaitOptions {
  deadlineMs?: number;
  initialIntervalMs?: number;
  maxIntervalMs?: number;
  maxArtifactBytes?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

export type AwaitResult =
  | { status: 'completed'; runId: number; conclusion: string; file: WitnessFile }
  | { status: 'no-artifact'; runId: number; conclusion: string; detail: string }
  | { status: 'timeout'; detail: string }
  | { status: 'error'; detail: string };

interface Run {
  id: number;
  status: string;
  conclusion: string;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function apiFailure(what: string, error: ApiError): AwaitResult {
  return { status: 'error', detail: `${what}: ${error.kind}: ${error.detail}` };
}

/** The newest run of the witness workflow for this commit; `undefined` when none has appeared yet. */
function pickRun(value: unknown, headSha: string): Run | undefined {
  const runs = isObject(value) && Array.isArray(value.workflow_runs) ? value.workflow_runs : [];
  let best: Run | undefined;
  for (const run of runs) {
    if (!isObject(run) || typeof run.id !== 'number' || typeof run.status !== 'string' || run.head_sha !== headSha) continue;
    if (typeof run.path === 'string' && !run.path.startsWith(WITNESS_WORKFLOW_PATH)) continue;
    if (best === undefined || run.id > best.id) best = { id: run.id, status: run.status, conclusion: typeof run.conclusion === 'string' ? run.conclusion : 'unknown' };
  }
  return best;
}

function pickArtifact(value: unknown): number | undefined {
  const list = isObject(value) && Array.isArray(value.artifacts) ? value.artifacts : [];
  for (const artifact of list) {
    if (isObject(artifact) && artifact.name === WITNESS_ARTIFACT_NAME && artifact.expired !== true && typeof artifact.id === 'number') return artifact.id;
  }
  return undefined;
}

/** Seconds to wait before each retry of a call that failed on the network. */
const NETWORK_WAITS_SECONDS = [30, 60, 120];

/** Runs `call`, trying again after a `network` failure; never waits past `deadline`, and other failures return at once. */
type Retrying = <T>(call: () => Promise<ApiResult<T>>) => Promise<ApiResult<T>>;

function networkRetrier(now: () => number, sleep: (ms: number) => Promise<void>, deadline: number): Retrying {
  return async <T>(call: () => Promise<ApiResult<T>>): Promise<ApiResult<T>> => {
    for (let attempt = 0; ; attempt++) {
      const result = await call();
      const wait = NETWORK_WAITS_SECONDS[attempt];
      if (result.ok || result.kind !== 'network' || wait === undefined || now() + wait * 1000 > deadline) return result;
      await sleep(wait * 1000);
    }
  };
}

async function fetchResult(client: GithubClient, fork: string, run: Run, options: AwaitOptions, retrying: Retrying): Promise<AwaitResult> {
  const { runId, conclusion } = { runId: run.id, conclusion: run.conclusion };
  const none = (detail: string): AwaitResult => ({ status: 'no-artifact', runId, conclusion, detail });
  const listed = await retrying(() => client.json('GET', `/repos/${fork}/actions/runs/${runId}/artifacts`));
  if (!listed.ok) return apiFailure('listing artifacts', listed);
  const artifactId = pickArtifact(listed.value);
  if (artifactId === undefined) return none(`run ${runId} ended ${conclusion} without a ${WITNESS_ARTIFACT_NAME} artifact`);
  const zip = await retrying(() => client.download(`/repos/${fork}/actions/artifacts/${artifactId}/zip`, options.maxArtifactBytes ?? 64 * 1024 * 1024));
  if (!zip.ok) return apiFailure('downloading the artifact', zip);
  let text: string;
  try {
    text = readZipEntry(zip.value, 'witness.json').toString('utf8');
  } catch (error) {
    if (error instanceof ZipError) return none(`artifact is unusable: ${error.message}`);
    throw error;
  }
  const parsed = parseWitnessFile(text);
  return parsed.ok ? { status: 'completed', runId, conclusion, file: parsed.value } : none(parsed.detail);
}

/** Poll until the witness run for `branch` at `headSha` completes, then return its results file. */
export async function awaitWitnessRun(client: GithubClient, forkName: string, branch: string, headSha: string, options: AwaitOptions = {}): Promise<AwaitResult> {
  const { fullName } = parseRepoName(forkName);
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const deadline = now() + (options.deadlineMs ?? 45 * 60_000);
  const retrying = networkRetrier(now, sleep, deadline);
  const query = new URLSearchParams({ branch, head_sha: headSha, per_page: '20' });
  let interval = options.initialIntervalMs ?? 5000;
  for (;;) {
    const listed = await retrying(() => client.json('GET', `/repos/${fullName}/actions/runs?${query.toString()}`));
    if (!listed.ok) return apiFailure('listing workflow runs', listed);
    const run = pickRun(listed.value, headSha);
    if (run?.status === 'completed') return fetchResult(client, fullName, run, options, retrying);
    if (now() + interval > deadline) return { status: 'timeout', detail: `no completed witness run for ${branch} at ${headSha} before the deadline${run === undefined ? ' (no run appeared)' : ` (run ${run.id} is ${run.status})`}` };
    await sleep(interval);
    interval = Math.min(interval * 1.5, options.maxIntervalMs ?? 30_000);
  }
}
