import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import { conditionLine, issueLine, sonarStep } from '../../src/inspect/sonar-check.ts';
import type { SonarInspect, SonarRequest } from '../../src/inspect/sonar-check.ts';
import type { LogRecord, RunLog } from '../../src/log/events.ts';
import { ERROR_GATE, ISSUES, analysisOf, fakeSonar, mainBranchLookup } from '../sonar/fake.ts';
import type { FakeSonar, FakeSonarParts } from '../sonar/fake.ts';
import type { SonarResult } from '../../src/sonar/client.ts';
import type { SonarGate, SonarIssue } from '../../src/sonar/parse.ts';

const HEAD = 'c'.repeat(40);
const AT = `main at ${HEAD.slice(0, 7)}`;
const PROJECT = 'egbujor-emmanuel_json-schema';
const dirs: string[] = [];
after(async () => {
  for (const dir of dirs) await rm(dir, { recursive: true, force: true });
});

interface Setup {
  request: SonarRequest;
  client: FakeSonar;
  events: Array<{ kind: string; data: unknown }>;
}

async function setup(parts: FakeSonarParts = {}, overrides: Partial<SonarRequest> = {}): Promise<Setup> {
  const runDir = await mkdtemp(join(tmpdir(), 'winshift-sonar-'));
  dirs.push(runDir);
  const client = fakeSonar(parts);
  const events: Setup['events'] = [];
  const log: RunLog = { event: (kind, data) => (events.push({ kind, data }), { ts: '', seq: 0, kind } as LogRecord) };
  const sonar: SonarInspect = { repo: 'acme/widgets', project: { organization: 'egbujor-emmanuel', projectKey: 'egbujor-emmanuel_json-schema' }, client, mainBranch: mainBranchLookup(parts.mainBranch), stopAt: Date.now() + 3_600_000, log, deadlineMs: 1000 };
  return { request: { sonar, clusterId: 'c-0123456789ab', headSha: HEAD, runDir, linuxPassed: true, ...overrides }, client, events };
}

describe('sonarStep', () => {
  test('gate OK passes: analysis of the head found, detail and evidence say so, the gate is logged', async () => {
    const { request, client, events } = await setup();
    const { check, summary } = await sonarStep(request);
    assert.equal(check.name, 'sonar');
    assert.equal(check.status, 'passed');
    assert.equal(check.detail, `quality gate OK on ${AT}, 0 new issues`);
    assert.deepEqual(check.problems, []);
    assert.deepEqual(summary, { status: 'passed', url: `https://sonarcloud.io/dashboard?id=${PROJECT}` });
    assert.deepEqual(client.calls, [`analysis ${PROJECT} ${HEAD}`, `gate ${PROJECT}`, `issues ${PROJECT}`]);
    assert.deepEqual(check.evidence, [join(request.runDir, 'sonar.json')]);
    const saved = JSON.parse(await readFile(check.evidence[0] as string, 'utf8')) as Record<string, unknown>;
    assert.deepEqual(Object.keys(saved), ['analysis', 'gate', 'issues']);
    assert.deepEqual(events, [{ kind: 'sonar.gate', data: { repo: 'acme/widgets', clusterId: 'c-0123456789ab', revision: HEAD, status: 'OK', newIssues: 0 } }]);
  });

  test('a main branch that cannot be read fails the check before SonarQube is asked for the analysis', async () => {
    const { request, client } = await setup({ mainBranch: { ok: false, kind: 'invalid-response', detail: 'the branches answer has no main branch with a valid name' } });
    const { check, summary } = await sonarStep(request);
    assert.equal(check.status, 'failed');
    assert.equal(check.detail, `could not read the main branch of ${PROJECT}: invalid-response: the branches answer has no main branch with a valid name`);
    assert.equal(summary.status, 'failed');
    assert.deepEqual(client.calls, []);
  });

  test('gate ERROR fails; the problems are the failed conditions and one line per new issue', async () => {
    const { request, events } = await setup({ gate: { ok: true, value: ERROR_GATE }, issues: { ok: true, value: ISSUES } });
    const { check, summary } = await sonarStep(request);
    assert.equal(check.status, 'failed');
    assert.equal(check.detail, `quality gate ERROR on ${AT}, 2 new issues`);
    assert.deepEqual(check.problems, ['new_reliability_rating 3 > 1', 'typescript:S1 BLOCKER src/lib.ts:7 Fix this bug', 'typescript:S2 MINOR src/util.ts Remove this smell']);
    assert.equal(summary.status, 'failed');
    assert.equal(summary.url, `https://sonarcloud.io/dashboard?id=${PROJECT}`);
    assert.deepEqual(events[0]?.data, { repo: 'acme/widgets', clusterId: 'c-0123456789ab', revision: HEAD, status: 'ERROR', newIssues: 2 });
    assert.equal(check.evidence.length, 1);
  });

  test('more issues than are listed are counted, and a gate that is neither OK nor ERROR does not pass', async () => {
    const many = { total: 80, issues: Array.from({ length: 60 }, (_, index) => ({ rule: 'r', severity: 'MINOR', type: 'BUG', path: `f${index}.ts`, line: index, message: 'm' })) };
    const failed = await sonarStep((await setup({ gate: { ok: true, value: ERROR_GATE }, issues: { ok: true, value: many } })).request);
    assert.equal(failed.check.problems.length, 1 + 50 + 1);
    assert.equal(failed.check.problems.at(-1), '...and 30 more new issues on SonarQube');
    const none = await sonarStep((await setup({ gate: { ok: true, value: { status: 'NONE', conditions: [], hasNewCodePeriod: true } } })).request);
    assert.equal(none.check.status, 'failed');
    assert.equal(none.check.detail, `quality gate NONE on ${AT}, 0 new issues`);
    assert.deepEqual(none.check.problems, []);
  });

  test('one new issue is singular, and unreadable issues leave the gate verdict as it is', async () => {
    const one = await sonarStep((await setup({ issues: { ok: true, value: { total: 1, issues: [] } } })).request);
    assert.equal(one.check.detail, `quality gate OK on ${AT}, 1 new issue`);
    const unread = await sonarStep((await setup({ issues: { ok: false, kind: 'http', status: 500, detail: 'HTTP 500' } })).request);
    assert.equal(unread.check.status, 'passed');
    assert.equal(unread.check.detail, `quality gate OK on ${AT}, new issues unknown`);
    assert.match(await readFile(unread.check.evidence[0] as string, 'utf8'), /http: HTTP 500/);
  });

  test('no analysis before the deadline fails with a clear detail that names the missing SONAR_TOKEN', async () => {
    const { request, client } = await setup({ analysis: { ok: false, kind: 'timeout', detail: `no analysis of ccccccc on the main branch of egbujor-emmanuel_json-schema appeared before the deadline (the last answer was HTTP 404)` } });
    const { check, summary } = await sonarStep(request);
    assert.equal(check.status, 'failed');
    assert.match(check.detail, /no analysis of ccccccc on the main branch of .* before the deadline/);
    assert.match(check.detail, /SONAR_TOKEN/);
    assert.equal(summary.status, 'failed');
    assert.equal(client.calls.length, 1, 'the gate is not read without an analysis');
    assert.deepEqual(check.evidence, []);
  });

  test('a client or gate error is a failed check naming the kind', async () => {
    const denied = await sonarStep((await setup({ analysis: { ok: false, kind: 'http', status: 403, detail: 'HTTP 403' } })).request);
    assert.match(denied.check.detail, /could not read the SonarQube analysis of ccccccc on main: http: HTTP 403/);
    const moved = await sonarStep((await setup({ analysis: { ok: false, kind: 'http', detail: 'the main branch moved on past ccccccc: its gate no longer describes this fix' } })).request);
    assert.equal(moved.check.status, 'failed');
    assert.match(moved.check.detail, /could not read the SonarQube analysis of ccccccc on main: http: the main branch moved on past ccccccc/);
    const noGate = await sonarStep((await setup({ gate: { ok: false, kind: 'not-found', status: 404, detail: 'HTTP 404' } })).request);
    assert.match(noGate.check.detail, /could not read the quality gate on main at ccccccc: not-found: HTTP 404/);
    assert.equal(noGate.summary.status, 'failed');
  });

  test('a patient with no project is skipped; so is a run after a failed witness; a crash is a failed check', async () => {
    const { request } = await setup();
    const none = await sonarStep({ ...request, sonar: undefined });
    assert.deepEqual(none, { check: { name: 'sonar', status: 'skipped', detail: 'no SonarQube project configured', problems: [], evidence: [] }, summary: { status: 'skipped' } });
    const early = await setup();
    const blocked = await sonarStep({ ...early.request, linuxPassed: false });
    assert.equal(blocked.check.status, 'skipped');
    assert.equal(blocked.check.detail, 'not run: an earlier check failed');
    assert.deepEqual(early.client.calls, [], 'no request is made');
    const crashed = await setup({ analysis: () => { throw new Error('boom'); } });
    const result = await sonarStep(crashed.request);
    assert.equal(result.check.status, 'failed');
    assert.equal(result.check.detail, 'the check crashed: boom');
    assert.equal(result.summary.status, 'failed');
  });

  test('the analysis the check waits for is the one of the head it was given', async () => {
    const seen: string[] = [];
    const { request } = await setup({ analysis: () => (seen.push('polled'), analysisOf(HEAD)) });
    await sonarStep(request);
    assert.deepEqual(seen, ['polled']);
  });
});

const BASE = 'b'.repeat(40);
const NO_PERIOD: SonarResult<SonarGate> = { ok: true, value: { status: 'NONE', conditions: [], hasNewCodePeriod: false } };
const NO_GATE = `no quality gate on ${AT} (SonarQube has no new-code period for ${PROJECT})`;
const dated = (rule: string, creationDate?: string, line = 1): SonarIssue => ({ rule, severity: 'MAJOR', type: 'CODE_SMELL', path: 'package.json', line, message: 'm', ...(creationDate === undefined ? {} : { creationDate }) });
const OLD = [dated('S8564', '2021-01-01T13:00:56+0000'), dated('S6505', '2026-02-02T05:21:10+0000', 20)];
const withBase = { baseSha: BASE, baseCommittedAt: '2026-12-20T10:00:00+01:00' };

describe('gate NONE without a new-code period', () => {
  test('issues dated before the patient commit are not counted: the check passes and says how many', async () => {
    const { request, events } = await setup({ gate: NO_PERIOD, issues: { ok: true, value: { total: 2, issues: OLD } } }, withBase);
    const { check, summary } = await sonarStep(request);
    assert.equal(check.status, 'passed');
    assert.equal(check.detail, `${NO_GATE}; 0 issues dated after the patient commit ${BASE.slice(0, 7)}, 2 older issues not counted`);
    assert.deepEqual(check.problems, []);
    assert.equal(summary.status, 'passed');
    const saved = JSON.parse(await readFile(check.evidence[0] as string, 'utf8')) as Record<string, unknown>;
    assert.equal(saved.baseSha, BASE);
    assert.equal(saved.baseCommittedAt, withBase.baseCommittedAt);
    assert.deepEqual(saved.counted, []);
    assert.deepEqual(saved.notCounted, ['S8564 package.json:1', 'S6505 package.json:20']);
    assert.deepEqual(events[0]?.data, { repo: 'acme/widgets', clusterId: 'c-0123456789ab', revision: HEAD, status: 'NONE', newIssues: 0, olderIssues: 2 });
  });

  test('an issue dated after the patient commit fails the check, and it is the only problem', async () => {
    const fresh = dated('S1', '2026-12-23T01:02:03+0000', 7);
    const { request, events } = await setup({ gate: NO_PERIOD, issues: { ok: true, value: { total: 3, issues: [...OLD, fresh] } } }, withBase);
    const { check, summary } = await sonarStep(request);
    assert.equal(check.status, 'failed');
    assert.equal(check.detail, `${NO_GATE}; 1 issues dated after the patient commit ${BASE.slice(0, 7)}`);
    assert.deepEqual(check.problems, [issueLine(fresh)]);
    assert.equal(summary.status, 'failed');
    assert.deepEqual(events[0]?.data, { repo: 'acme/widgets', clusterId: 'c-0123456789ab', revision: HEAD, status: 'NONE', newIssues: 1, olderIssues: 2 });
  });

  test('an issue with no (or an unreadable) creation date counts as new', async () => {
    const { request } = await setup({ gate: NO_PERIOD, issues: { ok: true, value: { total: 3, issues: [...OLD, dated('S2'), dated('S3', 'yesterday')] } } }, withBase);
    const { check } = await sonarStep(request);
    assert.equal(check.status, 'failed');
    assert.match(check.detail, /; 2 issues dated after the patient commit/);
    assert.deepEqual(check.problems.map((line) => line.split(' ')[0]), ['S2', 'S3']);
  });

  test('a gate NONE with a new-code period still fails as before, whatever the dates', async () => {
    const { request } = await setup({ gate: { ok: true, value: { status: 'NONE', conditions: [], hasNewCodePeriod: true } }, issues: { ok: true, value: { total: 2, issues: OLD } } }, withBase);
    const { check } = await sonarStep(request);
    assert.equal(check.status, 'failed');
    assert.equal(check.detail, `quality gate NONE on ${AT}, 2 new issues`);
    assert.equal(check.problems.length, 2);
  });

  test('OK and ERROR are not judged by dates', async () => {
    const ok = await sonarStep((await setup({ issues: { ok: true, value: { total: 2, issues: OLD } } }, withBase)).request);
    assert.equal(ok.check.status, 'passed');
    assert.equal(ok.check.detail, `quality gate OK on ${AT}, 2 new issues`);
    const error = await sonarStep((await setup({ gate: { ok: true, value: ERROR_GATE }, issues: { ok: true, value: { total: 2, issues: OLD } } }, withBase)).request);
    assert.equal(error.check.status, 'failed');
    assert.equal(error.check.problems.length, 1 + 2);
  });

  test('a base date that cannot be read fails the check with the reason, before SonarQube is asked', async () => {
    const { request, client } = await setup({}, { baseSha: BASE, baseDateError: 'git show failed: bad object' });
    const { check, summary } = await sonarStep(request);
    assert.equal(check.status, 'failed');
    assert.equal(check.detail, `could not read the date of the patient commit ${BASE.slice(0, 7)}: git show failed: bad object`);
    assert.equal(summary.status, 'failed');
    assert.deepEqual(client.calls, []);
  });

  test('with no base date given, or unreadable issues, the check fails instead of guessing', async () => {
    const none = await sonarStep((await setup({ gate: NO_PERIOD, issues: { ok: true, value: { total: 2, issues: OLD } } })).request);
    assert.equal(none.check.status, 'failed');
    assert.equal(none.check.detail, `${NO_GATE}; the date of the patient commit is not known`);
    const bad = await sonarStep((await setup({ gate: NO_PERIOD, issues: { ok: false, kind: 'http', status: 500, detail: 'HTTP 500' } }, withBase)).request);
    assert.equal(bad.check.status, 'failed');
    assert.equal(bad.check.detail, `${NO_GATE}; could not read the issues: http: HTTP 500`);
  });
});

describe('problem lines', () => {
  test('a condition is metric, value, comparison and limit; an issue is rule, severity, place and message', () => {
    assert.equal(conditionLine({ metric: 'new_coverage', status: 'ERROR', actual: '10', threshold: '80', comparator: 'LT' }), 'new_coverage 10 < 80');
    assert.equal(conditionLine({ metric: 'm', status: 'ERROR', comparator: 'EQ' }), 'm ? = ?');
    assert.equal(conditionLine({ metric: 'm', status: 'ERROR', actual: '1', threshold: '2' }), 'm 1 vs 2');
    assert.equal(issueLine({ rule: 'r', severity: 'MAJOR', type: 'BUG', path: 'a/b.ts', line: 3, message: ` ${'x'.repeat(400)} ` }), `r MAJOR a/b.ts:3 ${'x'.repeat(300)}`);
  });
});
