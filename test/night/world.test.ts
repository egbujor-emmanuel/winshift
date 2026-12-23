/**
 * The night worlds' helpers: every witness branch on the fork gets its own fake run (also when two commits share a
 * commit date, which a fast runner produces), and the watchdog report names the last events and the Tirion calls.
 */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { git } from '../../src/witness/git.ts';
import { startFakeGithub } from '../witness/server.ts';
import { describeWorld, lastEvents, startWatchdog } from './diagnose.ts';
import { followWitnessHead } from './world.ts';

const DATE = '2026-12-23T10:00:00+00:00';
const IDENTITY = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.test', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.test', GIT_AUTHOR_DATE: DATE, GIT_COMMITTER_DATE: DATE };
const roots: string[] = [];

after(async () => {
  for (const root of roots) await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

async function scratch(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'winshift-world-'));
  roots.push(root);
  return root;
}

async function runHead(url: string, asked: string): Promise<unknown> {
  const response = await fetch(`${url}/repos/bot/widgets/actions/runs?head_sha=${asked}`);
  const body = (await response.json()) as { workflow_runs: Array<{ head_sha: string }> };
  return body.workflow_runs[0]?.head_sha;
}

test('two witness branches with the same commit date each have a run of their own commit', async () => {
  const root = await scratch();
  const fork = join(root, 'fork.git');
  await mkdir(fork);
  await git(['init', '-q', '--bare'], { cwd: fork });
  const work = join(root, 'work');
  await mkdir(work);
  await git(['init', '-q'], { cwd: work });
  const heads: string[] = [];
  for (const name of ['a', 'b']) {
    await writeFile(join(work, name), name);
    await git(['add', '--', name], { cwd: work });
    await git(['-c', 'commit.gpgsign=false', 'commit', '-q', '-m', name], { cwd: work, env: IDENTITY });
    const head = await git(['rev-parse', 'HEAD'], { cwd: work });
    await git(['push', '-q', fork, `HEAD:refs/heads/winshift/witness/${head.slice(0, 7)}`], { cwd: work });
    heads.push(head);
  }
  const fake = await startFakeGithub({});
  const stop = followWitnessHead(fork, fake);
  try {
    await delay(400);
    assert.equal(await runHead(fake.server.url, heads[0] as string), heads[0]);
    assert.equal(await runHead(fake.server.url, heads[1] as string), heads[1]);
    assert.equal(await runHead(fake.server.url, 'c'.repeat(40)), fake.state.headSha, 'a commit the fork does not hold gets the default head');
  } finally {
    stop();
    await fake.server.close();
  }
});

test('the report names the last events of the night and every Tirion call', async () => {
  const root = await scratch();
  const day = join(root, 'runs', '2026-12-23');
  await mkdir(day, { recursive: true });
  const events = Array.from({ length: 50 }, (_, index) => JSON.stringify({ kind: 'event', seq: index }));
  await writeFile(join(day, 'events.jsonl'), `${events.join('\n')}\n`);
  const tirion = { calls: async () => [{ argv: ['--prompt', 'fix it'], cwd: 'worktree', secrets: [] }] };
  assert.equal(lastEvents(root).length, 40);
  assert.deepEqual(lastEvents(join(root, 'nothing')), []);
  const text = await describeWorld(root, tirion);
  assert.match(text, /"seq":49/);
  assert.doesNotMatch(text, /"seq":9\b/);
  assert.match(text, /fake Tirion calls \(1\)/);
  assert.match(text, /cwd worktree/);
});

test('the watchdog prints once after its time, and not at all when it is stopped first', async () => {
  const tirion = { calls: async () => [] };
  const written: string[] = [];
  startWatchdog(tmpdir(), tirion, 10, (text) => written.push(text));
  const stopped = startWatchdog(tmpdir(), tirion, 10, (text) => written.push(`stopped: ${text}`));
  stopped();
  await delay(200);
  assert.equal(written.length, 1);
  assert.match(written[0] as string, /still running after 10 ms/);
});
