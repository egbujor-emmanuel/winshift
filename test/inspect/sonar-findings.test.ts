import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import type { Cluster } from '../../src/diagnose/cluster.ts';
import { runFixer } from '../../src/fix/fixer.ts';
import type { FixerInput } from '../../src/fix/fixer.ts';
import { findingsOf } from '../../src/inspect/inspector.ts';
import type { CheckResult, Inspection } from '../../src/inspect/inspector.ts';
import { repairCluster } from '../../src/inspect/loop.ts';
import { sonarStep } from '../../src/inspect/sonar-check.ts';
import { fakeTirion, okResult } from '../fix/fake.ts';
import { ERROR_GATE, ISSUES, fakeSonar, mainBranchLookup } from '../sonar/fake.ts';
import { makeRepos } from '../witness/repo.ts';

const cleanups: (() => Promise<void>)[] = [];
after(async () => {
  for (const cleanup of cleanups) await cleanup();
});

const CLUSTER: Cluster = {
  id: 'c-0123456789ab',
  cls: 'PATH_SEPARATOR',
  evidence: 'a\\b',
  failures: [{ file: 'a.test.js', title: 'joins', message: 'm', classification: { cls: 'PATH_SEPARATOR', rule: 'r', evidence: 'a\\b' } }],
  knockOn: [],
  files: ['a.test.js'],
};

test('what SonarQube found goes to Tirion in the next round: the failed conditions and every new issue are in its prompt', async () => {
  const repos = await makeRepos();
  const fake = await fakeTirion([{ write: { 'src.txt': 'one\n' }, result: okResult('s-7') }, { write: { 'src.txt': 'two\n' }, result: okResult('s-7') }]);
  const scratch = await mkdtemp(join(tmpdir(), 'winshift-sonar-findings-'));
  cleanups.push(repos.cleanup, fake.cleanup, () => rm(scratch, { recursive: true, force: true }));
  const base: Omit<FixerInput, 'round'> = { repo: 'acme/widgets', repoDir: repos.patient, worktreeDir: join(scratch, 'wt'), sha: repos.sha, cluster: CLUSTER, journalDir: join(scratch, 'journal'), timeoutSeconds: 30, env: fake.env };
  const fix = (round: number, findings: readonly string[], resumeSession: string | undefined, previousHead: string | undefined) =>
    runFixer({ ...base, round, findings, ...(resumeSession === undefined ? {} : { resumeSession }), ...(previousHead === undefined ? {} : { previousHead }) });
  const passed = (name: CheckResult['name']): CheckResult => ({ name, status: 'passed', detail: 'ok', problems: [], evidence: [] });
  const sonar = { repo: 'acme/widgets', project: { organization: 'o', projectKey: 'o_k' }, client: fakeSonar({ gate: { ok: true, value: ERROR_GATE }, issues: { ok: true, value: ISSUES } }), mainBranch: mainBranchLookup(), stopAt: Date.now() + 60_000 };
  let rounds = 0;
  let scanned = '';
  const inspect = async (headSha: string): Promise<Inspection> => {
    if (rounds === 0) scanned = headSha;
    const accepted = rounds++ > 0;
    const gate = accepted ? undefined : await sonarStep({ sonar, clusterId: CLUSTER.id, headSha, runDir: join(scratch, 'inspect'), linuxPassed: true });
    const checks = [passed('cluster-tests'), passed('linux-witness'), gate?.check ?? passed('sonar')];
    return { accepted, headSha, checks, knockOnFixed: [], sonar: gate?.summary ?? { status: 'passed' } };
  };
  const result = await repairCluster(CLUSTER.id, fix, inspect);
  assert.equal(result.status, 'accepted', JSON.stringify(result));
  assert.equal(result.rounds, 2);
  assert.equal(findingsOf(result.inspections[0] as Inspection).length, 1);
  const calls = await fake.calls();
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1]?.argv.slice(0, 2), ['--resume', 's-7']);
  const prompt = calls[1]?.argv.join('\n') ?? '';
  for (const wanted of [`sonar: quality gate ERROR on main at ${scanned.slice(0, 7)}, 2 new issues`, 'new_reliability_rating 3 > 1', 'typescript:S1 BLOCKER src/lib.ts:7 Fix this bug', 'typescript:S2 MINOR src/util.ts Remove this smell']) {
    assert.ok(prompt.includes(wanted), wanted);
  }
});
