/**
 * Rechecking the open draft PRs when upstream moves (fake GitHub, fake Tirion, stubbed clock): a clean rebase reruns the
 * cluster's tests and anti-cheat and pushes the rebased branch to our fork with a lease; a conflict leaves the branch alone.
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
const worlds: World[] = [];

after(async () => {
  for (const world of worlds) await world.cleanup();
});

/** The fix branch of the one cluster, as the fork has it. */
async function forkBranch(w: World): Promise<{ ref: string; sha: string }> {
  const out = await git(['for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads/winshift/c-*'], { cwd: w.fork });
  const [ref = '', sha = ''] = out.split('\n')[0]?.split(' ') ?? [];
  return { ref, sha };
}

interface Moved {
  events: (kind: string) => Event[];
  before: { ref: string; sha: string };
  head: string;
  w: World;
}

/** A night whose upstream moves once (during the first sleep, after the first pass): `change` makes the new commit. */
async function nightWithMove(change: (source: string) => Promise<string>): Promise<Moved> {
  const w = await createWorld([FIXED]);
  worlds.push(w);
  const start = Date.now();
  let before = { ref: '', sha: '' };
  let head = '';
  const clock = stubClock(start, async () => {
    if (head !== '') return;
    before = await forkBranch(w);
    head = await change(w.source);
    await git(['push', '-q', w.upstream, 'HEAD'], { cwd: w.source });
  });
  await startNight(w.deps(clock), 2, PATIENTS);
  const all = readJsonLines<Event>(join(w.work, 'runs', localDate(new Date(start)), 'events.jsonl'));
  return { events: (kind) => all.filter((event) => event.kind === kind), before, head, w };
}

test('a clean rebase: the checks rerun and the rebased branch is pushed to the fork with a lease', { timeout: 290_000 }, async () => {
  const moved = await nightWithMove((source) => commitFile(source, 'README.md', 'a note\n'));
  const [rechecked] = moved.events('pr.rechecked');
  assert.equal(moved.events('pr.rechecked').length, 1, 'once, not once per round');
  assert.equal(rechecked?.status, 'passing');
  assert.equal(rechecked?.round, 2);
  assert.deepEqual(rechecked?.checks, ['cluster-tests:passed', 'anti-cheat:passed']);
  assert.equal(moved.events('pr.conflict').length, 0);
  assert.equal(moved.events('watch.unchanged')[0]?.count, 1);
  assert.equal(moved.events('watch.new_failures')[0]?.count, 0);
  assert.equal((await moved.w.tirion.calls()).length, 1, 'no Fixer run for a rebase');
  const after = await forkBranch(moved.w);
  assert.equal(after.ref, moved.before.ref);
  assert.notEqual(after.sha, moved.before.sha, 'the fork has the rebased head');
  await git(['merge-base', '--is-ancestor', moved.head, after.sha], { cwd: moved.w.fork });
  assert.equal(moved.w.fake.state.pulls.length, 1);
  assert.equal(moved.w.fake.state.comments.length, 0);
});

test('a rebase conflict is logged and the branch on the fork is left alone', { timeout: 290_000 }, async () => {
  const moved = await nightWithMove((source) => commitFile(source, 'src/join.js', "export const join = (...parts) => parts.join('\\\\'); // edited upstream\n"));
  assert.equal(moved.events('pr.conflict').length, 1);
  assert.equal(moved.events('pr.conflict')[0]?.status, 'conflict');
  assert.equal(moved.events('pr.rechecked').length, 0);
  assert.equal((await forkBranch(moved.w)).sha, moved.before.sha);
  assert.equal((await moved.w.tirion.calls()).length, 1);
});
