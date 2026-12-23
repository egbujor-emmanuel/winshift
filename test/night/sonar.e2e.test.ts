/**
 * A night over one patient that has a SonarQube project (fake GitHub, fake Tirion, a stubbed SonarQube API, stubbed clock):
 * only the witness push of the fix head carries the `sonar` job, the Inspector waits for the analysis of that head and
 * reads the gate, and the pull request, the events and the morning report show the gate.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { startNight } from '../../src/night/night.ts';
import { localDate } from '../../src/night/paths.ts';
import { git } from '../../src/witness/git.ts';
import { WITNESS_WORKFLOW_PATH } from '../../src/witness/workflow.ts';
import { okResult } from '../fix/fake.ts';
import { readJsonLines } from '../fixtures/child-process.ts';
import { createWorld, FIXED_JOIN, stubClock } from './world.ts';
import type { World } from './world.ts';

type Event = Record<string, unknown> & { kind: string };

const SONAR = { organization: 'egbujor-emmanuel', projectKey: 'egbujor-emmanuel_widgets' };
const worlds: World[] = [];
after(async () => {
  for (const world of worlds) await world.cleanup();
});

/** The SonarQube API as a stub: an analysis exists for the parent of every witness commit on the fork (the commits that were scanned). */
function sonarFetch(w: World, seen: URL[], gate: 'OK' | 'ERROR', branches: 'ok' | 'down' = 'ok'): typeof fetch {
  const answer = (body: unknown): Response => new Response(JSON.stringify(body), { status: 200 });
  return (async (input: URL | string | Request) => {
    const url = new URL(input as URL | string);
    seen.push(url);
    if (url.pathname === '/api/project_analyses/search') {
      const heads = (await git(['for-each-ref', '--format=%(objectname)', 'refs/heads/winshift/witness'], { cwd: w.fork })).split('\n').filter(Boolean);
      const scanned: Array<{ revision: string; depth: number }> = [];
      for (const head of heads) {
        const revision = await git(['rev-parse', `${head}^`], { cwd: w.fork });
        scanned.push({ revision, depth: Number(await git(['rev-list', '--count', revision], { cwd: w.fork })) });
      }
      // The main branch lists the newest analysis first: the deepest commit is the latest fix head.
      const revisions = scanned.sort((a, b) => b.depth - a.depth).map((item) => item.revision);
      return answer({ analyses: revisions.map((revision, index) => ({ key: `AX${index}`, date: '2026-12-22T01:00:00+0000', projectVersion: revision, revision })) });
    }
    if (url.pathname === '/api/project_branches/list') {
      return branches === 'ok' ? answer({ branches: [{ name: 'master', isMain: true, type: 'LONG' }, { name: 'winshift/witness/1b7cd3c', isMain: false, type: 'LONG' }] }) : new Response('{}', { status: 500 });
    }
    if (url.pathname === '/api/qualitygates/project_status') {
      const conditions = gate === 'OK' ? [] : [{ status: 'ERROR', metricKey: 'new_reliability_rating', comparator: 'GT', errorThreshold: '1', actualValue: '3' }];
      return answer({ projectStatus: { status: gate, conditions } });
    }
    if (url.pathname === '/api/issues/search') return answer({ paging: { total: 0 }, issues: [] });
    return new Response('{}', { status: 404 });
  }) as typeof fetch;
}

async function night(gate: 'OK' | 'ERROR', branches: 'ok' | 'down' = 'ok') {
  const w = await createWorld([{ write: { 'src/join.js': FIXED_JOIN }, result: okResult('sess-1', 'joined with a slash') }, { write: { 'src/join.js': `${FIXED_JOIN}// again\n` }, result: okResult('sess-1', 'again') }, { write: { 'src/join.js': `${FIXED_JOIN}// third\n` }, result: okResult('sess-1', 'third') }]);
  worlds.push(w);
  const seen: URL[] = [];
  const start = Date.now();
  const deps = { ...w.deps(stubClock(start)), sonar: { client: { fetch: sonarFetch(w, seen, gate, branches), retryWaitsSeconds: [] }, intervalMs: 1000, deadlineMs: 60_000 } };
  const summary = await startNight(deps, 1, [{ upstream: 'upstream-owner/widgets', sonar: SONAR }]);
  const events = readJsonLines<Event>(join(w.work, 'runs', localDate(new Date(start)), 'events.jsonl'));
  return { w, seen, summary, kinds: (kind: string) => events.filter((event) => event.kind === kind) };
}

test('a fix whose SonarQube gate is OK is accepted, and only the witness of the fix head carries the sonar job', { timeout: 280_000 }, async () => {
  const { w, seen, summary, kinds } = await night('OK');
  const witnessBranches = (await git(['for-each-ref', '--format=%(refname:short)', 'refs/heads/winshift/witness'], { cwd: w.fork })).split('\n').filter(Boolean);
  assert.equal(witnessBranches.length, 2, 'the patient commit and the fix head');
  const withJob: string[] = [];
  for (const branch of witnessBranches) {
    const workflow = await git(['show', `${branch}:${WITNESS_WORKFLOW_PATH}`], { cwd: w.fork });
    if (/^ {2}sonar:$/m.test(workflow)) withJob.push(workflow);
  }
  assert.equal(withJob.length, 1, 'the witness push of the patient commit has no sonar job');
  assert.match(withJob[0] as string, /-Dsonar\.projectKey=egbujor-emmanuel_widgets/);
  assert.equal((withJob[0] as string).split('-Dsonar.branch.name=master ').length, 3, 'both scans name the main branch the lookup found');
  assert.equal(seen.filter((url) => url.pathname === '/api/project_branches/list').length, 1, 'the main branch is looked up once per patient');
  assert.match(withJob[0] as string, /concurrency:\n {6}group: winshift-sonar-egbujor-emmanuel_widgets\n {6}cancel-in-progress: false/);

  const [result] = kinds('cluster.result');
  assert.equal(result?.status, 'accepted', JSON.stringify(result));
  assert.ok((result?.checks as string[]).includes('sonar:passed'));
  assert.equal((result?.sonar as { status: string }).status, 'passed');
  const [gate] = kinds('sonar.gate');
  assert.deepEqual({ ...gate, ts: undefined, seq: undefined }, { kind: 'sonar.gate', repo: 'upstream-owner/widgets', clusterId: result?.clusterId, revision: gate?.revision, status: 'OK', newIssues: 0, ts: undefined, seq: undefined });
  assert.match(String(gate?.revision), /^[0-9a-f]{40}$/);
  assert.ok(seen.some((url) => url.pathname === '/api/project_analyses/search' && url.searchParams.get('project') === SONAR.projectKey));
  assert.ok(seen.every((url) => !url.searchParams.has('branch')), 'no request carries a branch');

  assert.equal(w.fake.state.pulls.length, 1);
  assert.match(String(w.fake.state.pulls[0]?.body), /- sonar: \*\*passed\*\* - quality gate OK on main at [0-9a-f]{7}, 0 new issues - https:\/\/sonarcloud\.io\/dashboard\?id=egbujor-emmanuel_widgets\)?(\s|$)/m);
  assert.match(readFileSync(summary.reportFile, 'utf8'), /SonarQube gate: passed - quality gate OK/);
  assert.match(readFileSync(join(summary.runDir, 'report.html'), 'utf8'), /SonarQube gate: passed/);
  const report = JSON.parse(readFileSync(join(summary.runDir, 'report.json'), 'utf8')) as { patients: Array<{ clusters: Array<{ sonar?: { status: string } }> }> };
  assert.equal(report.patients[0]?.clusters[0]?.sonar?.status, 'passed');
});

test('when the main branch cannot be read the witness has no sonar job and the sonar check fails with the reason, never a guessed name', { timeout: 280_000 }, async () => {
  const { w, seen, kinds } = await night('OK', 'down');
  const witnessBranches = (await git(['for-each-ref', '--format=%(refname:short)', 'refs/heads/winshift/witness'], { cwd: w.fork })).split('\n').filter(Boolean);
  for (const branch of witnessBranches) {
    const workflow = await git(['show', `${branch}:${WITNESS_WORKFLOW_PATH}`], { cwd: w.fork });
    assert.ok(!/^ {2}sonar:$/m.test(workflow), `${branch} has no sonar job`);
  }
  const [result] = kinds('cluster.result');
  assert.equal(result?.status, 'needs-human', JSON.stringify(result));
  assert.ok((result?.checks as string[]).includes('sonar:failed'));
  assert.equal((result?.sonar as { detail: string }).detail, 'could not read the main branch of egbujor-emmanuel_widgets: http: HTTP 500');
  assert.equal(seen.filter((url) => url.pathname === '/api/project_branches/list').length, 1, 'asked once, not once per round');
  assert.equal(kinds('sonar.gate').length, 0);
});

test('a fix the gate rejects goes back to Tirion until the rounds run out, and "Needs you" says SonarQube alone rejected it', { timeout: 280_000 }, async () => {
  const { w, summary, kinds } = await night('ERROR');
  const [result] = kinds('cluster.result');
  assert.equal(result?.status, 'needs-human', JSON.stringify(result));
  assert.equal(kinds('sonar.gate').length, 3, 'one read per round');
  assert.equal((await w.tirion.calls()).length, 3);
  assert.ok((await w.tirion.calls())[1]?.argv.join('\n').includes('new_reliability_rating 3 > 1'), 'the failed condition is in the next prompt');
  assert.equal(w.fake.state.pulls.length, 0, 'no draft PR for a fix SonarQube refused');
  const md = readFileSync(summary.reportFile, 'utf8');
  assert.match(md, /### Needs you\n\n- upstream-owner\/widgets .*\[rejected only by SonarQube: quality gate ERROR on main at [0-9a-f]{7}/);
});
