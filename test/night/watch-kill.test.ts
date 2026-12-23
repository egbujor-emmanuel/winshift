/**
 * A night killed with SIGKILL in the middle of a watch round (after the PR comment, while the Fixer works on the new
 * cluster) resumes the same round: no second comment, no second Fixer run for the first cluster, one pull request each.
 * The night runs as a process with rounds of a few seconds; the upstream moves once, after the first round.
 */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { localDate } from '../../src/night/paths.ts';
import { git } from '../../src/witness/git.ts';
import { okResult } from '../fix/fake.ts';
import type { FakeStep } from '../fix/fake.ts';
import { readJsonLines } from '../fixtures/child-process.ts';
import { commitFile } from '../witness/repo.ts';
import { createWorld, FIXED_JOIN, startChild, waitFor, waitForOrExit, waitUntilGone, writeStop } from './world.ts';
import type { World } from './world.ts';

type Event = Record<string, unknown> & { kind: string };

const FIXED: FakeStep = { write: { 'src/join.js': FIXED_JOIN }, result: okResult('sess-1', 'joined with a slash') };
const HANG = { hang: true, exit: 1 } as unknown as FakeStep;
const FIXED_PAD: FakeStep = { write: { 'lib/pad.js': 'export const pad = (text) => `${text} `;\n' }, result: okResult('sess-2', 'padded') };
const PAD_TEST = "import assert from 'node:assert/strict';\nimport test from 'node:test';\nimport { pad } from './pad.js';\n\ntest('pads with a space', () => {\n  assert.equal(pad('a'), 'a ');\n});\n";
const ROUND_SECONDS_AS_MINUTES = '0.05';
const worlds: World[] = [];

after(async () => {
  for (const world of worlds) await world.cleanup();
});

async function moveUpstream(w: World): Promise<void> {
  await commitFile(w.source, 'src/join.js', FIXED_JOIN);
  await commitFile(w.source, 'lib/pad.js', 'export const pad = (text) => text;\n');
  await commitFile(w.source, 'lib/pad.test.js', PAD_TEST);
  await git(['push', '-q', w.upstream, 'HEAD'], { cwd: w.source });
}

test('a night killed in the middle of a watch round resumes it without a second comment or a repeated Fixer run', { timeout: 600_000 }, async () => {
  const w = await createWorld([FIXED, HANG, FIXED_PAD]);
  worlds.push(w);
  const eventsFile = join(w.work, 'runs', localDate(new Date()), 'events.jsonl');
  const events = (): Event[] => (existsSync(eventsFile) ? readJsonLines<Event>(eventsFile) : []);
  const count = (kind: string): number => events().filter((event) => event.kind === kind).length;
  const env = { WINSHIFT_WATCH_MINUTES: ROUND_SECONDS_AS_MINUTES };
  const first = startChild('night', w, env);
  await waitFor(() => count('watch.round') >= 1, 300_000, 'the first watch round');
  await moveUpstream(w);
  await waitFor(async () => (await w.tirion.calls()).length >= 2, 240_000, 'the Fixer working on the new cluster');
  assert.equal(w.fake.state.comments.length, 1, 'the comment came before the Fixer run');
  first.child.kill('SIGKILL');
  assert.equal((await first.exited).signal, 'SIGKILL');
  await waitUntilGone(first.child);
  const resumed = startChild('resume', w, env);
  await waitForOrExit(() => count('cluster.result') >= 2, resumed, 300_000, 'the new cluster accepted after the resume');
  await writeStop(join(w.work, 'runs', localDate(new Date())));
  const done = await resumed.exited;
  assert.equal(done.code, 0, `resume failed:\n${done.stderr}\n${done.stdout}`);
  const all = events();
  const of = (kind: string): Event[] => all.filter((event) => event.kind === kind);
  assert.equal(w.fake.state.comments.length, 1, 'one comment in all');
  assert.equal((await w.tirion.calls()).length, 3, 'first cluster once, the new cluster killed and redone');
  assert.deepEqual(of('cluster.result').map((event) => event.status), ['accepted', 'accepted']);
  assert.equal(w.fake.state.pulls.length, 2);
  assert.equal(of('pr.opened').length, 2);
  const rounds = of('watch.round').map((event) => event.round);
  assert.equal(new Set(rounds).size, rounds.length, 'a resumed round is not started a second time');
  assert.equal(of('night.stop_requested').length, 1);
  assert.equal(of('night.end').length, 1);
});
