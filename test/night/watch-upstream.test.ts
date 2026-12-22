/**
 * Watching upstream (fake GitHub, fake Tirion, stubbed clock): a new upstream commit that fixes one cluster's test and
 * adds a new Windows-only failure is told apart by test key, the Fixer works on the new cluster only and the fixed
 * cluster's draft PR gets one comment, on our fork.
 */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { startNight } from '../../src/night/night.ts';
import { localDate } from '../../src/night/paths.ts';
import { git } from '../../src/witness/git.ts';
import { okResult } from '../fix/fake.ts';
import type { FakeStep } from '../fix/fake.ts';
import { readJsonLines } from '../fixtures/child-process.ts';
import { commitFile } from '../witness/repo.ts';
import { createWorld, FIXED_JOIN, PATIENTS, stubClock } from './world.ts';
import type { World } from './world.ts';

type Event = Record<string, unknown> & { kind: string };

const FIXED: FakeStep = { write: { 'src/join.js': FIXED_JOIN }, result: okResult('sess-1', 'joined with a slash') };
const FIXED_PAD: FakeStep = { write: { 'lib/pad.js': 'export const pad = (text) => `${text} `;\n' }, result: okResult('sess-2', 'padded') };
const PAD_TEST = "import assert from 'node:assert/strict';\nimport test from 'node:test';\nimport { pad } from './pad.js';\n\ntest('pads with a space', () => {\n  assert.equal(pad('a'), 'a ');\n});\n";
const worlds: World[] = [];

after(async () => {
  for (const world of worlds) await world.cleanup();
});

/** The upstream moves on: the join test is fixed and a new failing test arrives. */
async function moveUpstream(w: World): Promise<void> {
  await commitFile(w.source, 'src/join.js', FIXED_JOIN);
  await commitFile(w.source, 'lib/pad.js', 'export const pad = (text) => text;\n');
  await commitFile(w.source, 'lib/pad.test.js', PAD_TEST);
  await git(['push', '-q', w.upstream, 'HEAD'], { cwd: w.source });
}

test('a new upstream commit: one fixed cluster (commented on our fork), one new cluster (fixed by the Fixer)', { timeout: 290_000 }, async () => {
  const w = await createWorld([FIXED, FIXED_PAD]);
  worlds.push(w);
  const start = Date.now();
  let moved = false;
  const clock = stubClock(start, async () => {
    if (moved) return;
    moved = true;
    await moveUpstream(w);
  });
  await startNight(w.deps(clock), 2, PATIENTS);
  const events = readJsonLines<Event>(join(w.work, 'runs', localDate(new Date(start)), 'events.jsonl'));
  const of = (kind: string): Event[] => events.filter((event) => event.kind === kind);
  assert.equal(of('watch.new_failures').length, 1);
  assert.equal(of('watch.new_failures')[0]?.count, 1);
  assert.equal(of('watch.new_failures')[0]?.round, 2);
  assert.equal(of('watch.fixed_upstream')[0]?.count, 1);
  assert.equal(of('watch.unchanged')[0]?.count, 0);
  assert.equal((await w.tirion.calls()).length, 2, 'one Fixer call for the first cluster, one for the new cluster only');
  assert.deepEqual(of('cluster.result').map((event) => event.status), ['accepted', 'accepted']);
  assert.equal(of('cluster.fixed_upstream')[0]?.commented, true);
  assert.equal(w.fake.state.comments.length, 1, 'one comment, not one per round');
  assert.equal(w.fake.state.comments[0]?.issue, 1);
  assert.equal(w.fake.state.pulls.length, 2);
  const commentCalls = w.fake.server.seen.filter((seen) => seen.url.includes('/comments'));
  assert.ok(commentCalls.length > 0 && commentCalls.every((seen) => seen.url.startsWith('/repos/bot/widgets/')), 'comments go to our fork only');
});
