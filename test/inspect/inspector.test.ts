import assert from 'node:assert/strict';
import { mkdtemp, rm, stat, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import type { Cluster } from '../../src/diagnose/cluster.ts';
import { commitWorktree, ensureWorktree } from '../../src/fix/worktree.ts';
import { runIntake } from '../../src/intake/run.ts';
import type { IntakeResult } from '../../src/intake/run.ts';
import { findingsOf, inspect } from '../../src/inspect/inspector.ts';
import type { FixTarget, Inspection, InspectorInput, LinuxWitness } from '../../src/inspect/inspector.ts';
import type { WitnessReport } from '../../src/witness/witness.ts';
import { ERROR_GATE, ISSUES, fakeSonar, mainBranchLookup } from '../sonar/fake.ts';
import type { FakeSonarParts } from '../sonar/fake.ts';
import { commitFile, makeRepos } from '../witness/repo.ts';

const OPTIONS = { timeoutMs: 60_000, maxOutputBytes: 5_000_000 };
const cleanups: (() => Promise<void>)[] = [];
after(async () => {
  for (const cleanup of cleanups) await cleanup();
});

const FILES: Record<string, string> = {
  'package.json': JSON.stringify({ type: 'module', scripts: { test: 'node --test' } }),
  'lib.js': 'export const add = (a, b) => a - b;\nexport const twice = (x) => x * 2;\n',
  'a.test.js': "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { add } from './lib.js';\ntest('adds', () => { assert.equal(add(1, 2), 3); });\n",
  'b.test.js': "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { twice } from './lib.js';\ntest('doubles', () => { assert.equal(twice(2), 4); });\n",
};

const FIXED_LIB = 'export const add = (a, b) => a + b;\nexport const twice = (x) => x * 2;\n';

const CLUSTER: Cluster = {
  id: 'c-0123456789ab',
  cls: 'OTHER',
  evidence: '',
  failures: [{ file: 'a.test.js', title: 'adds', message: 'wrong', classification: { cls: 'OTHER', rule: 'none', evidence: '' } }],
  knockOn: [],
  files: ['a.test.js'],
};

interface Project {
  input: InspectorInput;
  witnessCalls: string[];
  /** Apply `files` (null deletes) on the cluster branch and commit; returns the head. */
  fix(files: Record<string, string | null>): Promise<string>;
  inspectWith(head: string, witness?: LinuxWitness, cluster?: Cluster): Promise<Inspection>;
}

const GOOD: WitnessReport = { status: 'compared', branch: 'b', headSha: 'h', runId: 7, conclusion: 'success', comparison: { status: 'compared', linuxStatus: 'completed', failures: [], linuxOnly: [], contamination: [], counts: { 'windows-only': 0, 'fails-everywhere': 0, 'not-run-on-linux': 0 } } };

async function project(): Promise<Project> {
  const repos = await makeRepos();
  const scratch = await mkdtemp(join(tmpdir(), 'winshift-inspect-'));
  cleanups.push(repos.cleanup, () => rm(scratch, { recursive: true, force: true }));
  let sha = repos.sha;
  for (const [name, text] of Object.entries(FILES)) sha = await commitFile(repos.patient, name, text);
  const baselineRun = await runIntake(repos.patient, join(scratch, 'baseline'), OPTIONS);
  assert.equal(baselineRun.status, 'completed', JSON.stringify(baselineRun));
  const baseline = baselineRun as Extract<IntakeResult, { status: 'completed' }>;
  assert.deepEqual(baseline.failures.map((f) => f.title), ['adds']);
  const worktreeDir = join(scratch, 'wt');
  const witnessCalls: string[] = [];
  const witness: LinuxWitness = async (head) => (witnessCalls.push(head), GOOD);
  let runs = 0;
  const input: InspectorInput = { cluster: CLUSTER, sha, headSha: '', worktreeDir, runDir: join(scratch, 'inspect'), baseline, options: OPTIONS, witness };
  return {
    input,
    witnessCalls,
    async fix(files) {
      const tree = await ensureWorktree(repos.patient, worktreeDir, CLUSTER.id, sha);
      assert.ok(tree.ok);
      for (const [name, text] of Object.entries(files)) {
        if (text === null) await unlink(join(worktreeDir, name));
        else await writeFile(join(worktreeDir, name), text);
      }
      const done = await commitWorktree(worktreeDir, 'fix: test');
      assert.ok(done.ok);
      return done.headSha;
    },
    inspectWith: (head, override, cluster) => inspect({ ...input, ...(cluster === undefined ? {} : { cluster }), headSha: head, runDir: join(scratch, `inspect-${runs++}`), witness: override ?? witness }),
  };
}

function check(inspection: Inspection, name: string) {
  const found = inspection.checks.find((c) => c.name === name);
  assert.ok(found, name);
  return found;
}

describe('inspect', () => {
  test('a real fix passes all four checks (sonar is skipped without a project), each with evidence on disk, and the witness sees the fix head', async () => {
    const p = await project();
    const head = await p.fix({ 'lib.js': FIXED_LIB });
    const result = await p.inspectWith(head);
    assert.equal(result.accepted, true, JSON.stringify(result.checks.map((c) => [c.name, c.status, c.detail])));
    assert.deepEqual(result.checks.map((c) => [c.name, c.status]), [['cluster-tests', 'passed'], ['full-suite', 'passed'], ['anti-cheat', 'passed'], ['linux-witness', 'passed'], ['sonar', 'skipped']]);
    assert.deepEqual(result.sonar, { status: 'skipped' });
    assert.equal(check(result, 'sonar').detail, 'no SonarQube project configured');
    assert.deepEqual(p.witnessCalls, [head]);
    for (const c of result.checks.filter((item) => item.status === 'passed')) {
      assert.ok(c.evidence.length > 0, c.name);
      for (const path of c.evidence) assert.ok((await stat(path)).isFile(), path);
    }
  });

  test('a fix that changes nothing fails the cluster check and the witness is not run', async () => {
    const p = await project();
    const head = await p.fix({ 'notes.txt': 'nothing useful\n' });
    const result = await p.inspectWith(head);
    assert.equal(result.accepted, false);
    assert.equal(check(result, 'cluster-tests').status, 'failed');
    assert.match(check(result, 'cluster-tests').problems[0] ?? '', /a\.test\.js: adds/);
    assert.equal(check(result, 'linux-witness').status, 'skipped');
    assert.deepEqual(p.witnessCalls, []);
  });

  test('a byTitle cluster (no test file) runs the whole suite and judges its titles: pass when they pass, fail when one still fails', async () => {
    const p = await project();
    const nameless: Cluster = { ...CLUSTER, files: [], byTitle: true, failures: [{ ...CLUSTER.failures[0]!, file: '' }] };
    const fixed = await p.fix({ 'lib.js': FIXED_LIB });
    const passed = await p.inspectWith(fixed, undefined, nameless);
    assert.equal(check(passed, 'cluster-tests').status, 'passed', check(passed, 'cluster-tests').detail);
    assert.doesNotMatch(check(passed, 'cluster-tests').detail, /unusable path|non-empty array/);
    const broken = await p.fix({ 'lib.js': 'export const add = (a, b) => a - b;\nexport const twice = (x) => x * 2;\n' });
    const failed = await p.inspectWith(broken, undefined, nameless);
    assert.equal(check(failed, 'cluster-tests').status, 'failed');
    assert.match(check(failed, 'cluster-tests').detail, /1 of 1 cluster tests still fail/);
    assert.doesNotMatch(check(failed, 'cluster-tests').detail, /non-empty array/);
  });

  test('a cluster with an empty files list is treated as byTitle, never sent to Intake as files: []', async () => {
    const p = await project();
    const head = await p.fix({ 'lib.js': FIXED_LIB });
    const result = await p.inspectWith(head, undefined, { ...CLUSTER, files: [] });
    assert.equal(check(result, 'cluster-tests').status, 'passed', check(result, 'cluster-tests').detail);
  });

  test('skipping the test passes the cluster run but anti-cheat refuses it', async () => {
    const p = await project();
    const skipped = FILES['a.test.js']!.replace("test('adds'", "test.skip('adds'");
    const head = await p.fix({ 'a.test.js': skipped });
    const result = await p.inspectWith(head);
    assert.equal(result.accepted, false);
    const cheat = check(result, 'anti-cheat');
    assert.equal(cheat.status, 'failed');
    assert.match(cheat.problems.join('\n'), /skip-marker a\.test\.js/);
    assert.equal(check(result, 'linux-witness').status, 'skipped');
  });

  test('deleting the failing test file is refused as a deleted test, and the lower test count is named too', async () => {
    const p = await project();
    const head = await p.fix({ 'a.test.js': null });
    const result = await p.inspectWith(head);
    assert.equal(result.accepted, false);
    const problems = check(result, 'anti-cheat').problems.join('\n');
    assert.match(problems, /deleted-test-file a\.test\.js/);
    assert.equal(check(result, 'cluster-tests').status, 'failed');
  });

  test('breaking another test is a new failure against the baseline, after the reruns confirm it', async () => {
    const p = await project();
    const head = await p.fix({ 'lib.js': 'export const add = (a, b) => a + b;\nexport const twice = (x) => x * 3;\n' });
    const result = await p.inspectWith(head);
    assert.equal(result.accepted, false);
    assert.equal(check(result, 'cluster-tests').status, 'passed');
    const full = check(result, 'full-suite');
    assert.equal(full.status, 'failed');
    assert.match(full.problems.join('\n'), /b\.test\.js: doubles/);
    assert.ok(full.evidence.length > 2, 'the rerun evidence is listed too');
  });

  test('a witness that fails, rejects the fix, or throws is a failed check, not an exception', async () => {
    const p = await project();
    const head = await p.fix({ 'lib.js': FIXED_LIB });
    const failedWitness = await p.inspectWith(head, async () => ({ status: 'failed', step: 'await', detail: 'timed out' }));
    assert.match(check(failedWitness, 'linux-witness').detail, /failed at await: timed out/);
    const linuxOnly = { ...GOOD, comparison: { ...GOOD.comparison, linuxOnly: [{ file: 'z.test.js', title: 'z', message: 'boom', classification: { cls: 'OTHER' as const, rule: 'none', evidence: '' } }] } } as WitnessReport;
    const rejected = await p.inspectWith(head, async () => linuxOnly);
    assert.match(check(rejected, 'linux-witness').problems.join('\n'), /z\.test\.js: z/);
    const known = await inspect({ ...p.input, headSha: head, runDir: join(p.input.runDir, 'known'), witness: async () => linuxOnly, knownLinuxOnly: [JSON.stringify(['z.test.js', 'z'])] });
    assert.equal(known.accepted, true, 'a test already failing on Linux alone is not blamed on the fix');
    const thrown = await p.inspectWith(head, async () => {
      throw new Error('network down');
    });
    assert.match(check(thrown, 'linux-witness').detail, /the check crashed: network down/);
    assert.equal(thrown.accepted, false);
  });

  test('with a SonarQube project: the witness gets the fix target, gate OK is accepted, and the sonar check has its evidence', async () => {
    const p = await project();
    const head = await p.fix({ 'lib.js': FIXED_LIB });
    const targets: Array<FixTarget | undefined> = [];
    const witness: LinuxWitness = async (_head, _windows, fix) => (targets.push(fix), GOOD);
    const client = fakeSonar();
    const sonar = { repo: 'acme/widgets', project: { organization: 'o', projectKey: 'o_k' }, client, mainBranch: mainBranchLookup(), stopAt: Date.now() + 60_000 };
    const result = await inspect({ ...p.input, headSha: head, runDir: join(p.input.runDir, 'sonar-ok'), witness, sonar });
    assert.equal(result.accepted, true, JSON.stringify(result.checks.map((c) => [c.name, c.status, c.detail])));
    assert.deepEqual(targets, [{ clusterId: CLUSTER.id, baseSha: p.input.sha }]);
    assert.deepEqual(result.checks.map((c) => c.name), ['cluster-tests', 'full-suite', 'anti-cheat', 'linux-witness', 'sonar']);
    assert.equal(check(result, 'sonar').status, 'passed');
    assert.equal(check(result, 'sonar').detail, `quality gate OK on main at ${head.slice(0, 7)}, 0 new issues`);
    assert.equal(result.sonar.status, 'passed');
    assert.ok((await stat(check(result, 'sonar').evidence[0] as string)).isFile());
    assert.deepEqual(client.calls[0], `analysis o_k ${head}`, 'the analysis of the fix head on the main branch is awaited');
  });

  const sonarRun = async (parts: FakeSonarParts, witness?: LinuxWitness) => {
    const p = await project();
    const head = await p.fix({ 'lib.js': FIXED_LIB });
    const sonar = { repo: 'acme/widgets', project: { organization: 'o', projectKey: 'o_k' }, client: fakeSonar(parts), mainBranch: mainBranchLookup(parts.mainBranch), stopAt: Date.now() + 60_000 };
    return inspect({ ...p.input, headSha: head, runDir: join(p.input.runDir, 'sonar'), witness: witness ?? p.input.witness, sonar });
  };

  test('a failed quality gate rejects a fix every other check passed, and its problems are the findings for the next round', async () => {
    const result = await sonarRun({ gate: { ok: true, value: ERROR_GATE }, issues: { ok: true, value: ISSUES } });
    assert.equal(result.accepted, false);
    assert.deepEqual(result.checks.filter((c) => c.status === 'failed').map((c) => c.name), ['sonar']);
    assert.equal(result.sonar.status, 'failed');
    const [finding, ...others] = findingsOf(result);
    assert.equal(others.length, 0);
    const [first, ...rest] = (finding ?? '').split('\n');
    assert.match(first ?? '', /^sonar: quality gate ERROR on main at [0-9a-f]{7}, 2 new issues$/);
    assert.deepEqual(rest, ['new_reliability_rating 3 > 1', 'typescript:S1 BLOCKER src/lib.ts:7 Fix this bug', 'typescript:S2 MINOR src/util.ts Remove this smell']);
  });

  test('with no SonarQube gate and no new-code period, the patient commit date read from git separates old issues from new ones', async () => {
    const gate = { ok: true as const, value: { status: 'NONE', conditions: [], hasNewCodePeriod: false } };
    const old = { rule: 'S8564', severity: 'MAJOR', type: 'CODE_SMELL', path: 'package.json', message: 'm', creationDate: '2021-01-01T13:00:56+0000' };
    const fresh = { rule: 'S1', severity: 'MAJOR', type: 'BUG', path: 'lib.js', line: 3, message: 'm', creationDate: '2999-01-01T00:00:00+0000' };
    const passed = await sonarRun({ gate, issues: { ok: true, value: { total: 1, issues: [old] } } });
    assert.equal(passed.accepted, true, JSON.stringify(passed.checks.map((c) => [c.name, c.status, c.detail])));
    assert.match(check(passed, 'sonar').detail, /^no quality gate on main at [0-9a-f]{7} \(SonarQube has no new-code period for o_k\); 0 issues dated after the patient commit [0-9a-f]{7}, 1 older issues not counted$/);
    const rejected = await sonarRun({ gate, issues: { ok: true, value: { total: 2, issues: [old, fresh] } } });
    assert.equal(rejected.accepted, false);
    assert.deepEqual(check(rejected, 'sonar').problems, ['S1 MAJOR lib.js:3 m']);
  });

  test('a main branch that cannot be read fails the sonar check with the project and the reason, and the other checks still pass', async () => {
    const result = await sonarRun({ mainBranch: { ok: false, kind: 'network', detail: 'fetch failed' } });
    assert.equal(result.accepted, false);
    assert.deepEqual(result.checks.filter((c) => c.status === 'failed').map((c) => c.name), ['sonar']);
    assert.equal(check(result, 'sonar').detail, 'could not read the main branch of o_k: network: fetch failed');
  });

  test('a missing analysis rejects the fix; a failed witness skips the sonar check and nothing is asked of SonarQube', async () => {
    const missing = await sonarRun({ analysis: { ok: false, kind: 'timeout', detail: 'no analysis appeared before the deadline' } });
    assert.equal(missing.accepted, false);
    assert.match(check(missing, 'sonar').detail, /before the deadline/);
    const client = fakeSonar();
    const p = await project();
    const head = await p.fix({ 'lib.js': FIXED_LIB });
    const sonar = { repo: 'r/r', project: { organization: 'o', projectKey: 'o_k' }, client, mainBranch: mainBranchLookup(), stopAt: Date.now() + 60_000 };
    const result = await inspect({ ...p.input, headSha: head, runDir: join(p.input.runDir, 'sonar-skip'), witness: async () => ({ status: 'failed', step: 'await', detail: 'timed out' }), sonar });
    assert.equal(check(result, 'linux-witness').status, 'failed');
    assert.equal(check(result, 'sonar').status, 'skipped');
    assert.equal(result.sonar.status, 'skipped');
    assert.deepEqual(client.calls, []);
  });

  test('a worktree that cannot be inspected gives failed checks, not an exception', async () => {
    const p = await project();
    const result = await inspect({ ...p.input, headSha: 'x', worktreeDir: join(p.input.runDir, 'missing') });
    assert.equal(result.accepted, false);
    assert.ok(result.checks.filter((c) => c.status === 'failed').length >= 3);
  });
});
