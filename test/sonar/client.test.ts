import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { createSonarClient, SONAR_BASE_URL } from '../../src/sonar/client.ts';

const SHA = 'a'.repeat(40);
const OTHER = 'b'.repeat(40);
const KEY = 'egbujor-emmanuel_json-schema';

type Answer = { status?: number; body?: unknown; raw?: string } | Error;

interface Stub {
  fetch: typeof fetch;
  urls: URL[];
  headers: Array<Record<string, string>>;
}

/** A fetch that answers from `script` in order (the last answer repeats). */
function stub(script: Answer[]): Stub {
  const urls: URL[] = [];
  const headers: Array<Record<string, string>> = [];
  let index = 0;
  const fetchStub = async (input: URL | string | Request, init?: RequestInit): Promise<Response> => {
    urls.push(new URL(input as URL | string));
    headers.push({ ...(init?.headers as Record<string, string> | undefined) });
    const answer = script[Math.min(index++, script.length - 1)] as Answer;
    if (answer instanceof Error) throw answer;
    return new Response(answer.raw ?? JSON.stringify(answer.body ?? {}), { status: answer.status ?? 200 });
  };
  return { fetch: fetchStub as typeof fetch, urls, headers };
}

function fakeClock(start = 1_000_000) {
  let now = start;
  const slept: number[] = [];
  return { start, now: () => now, sleep: async (ms: number) => { slept.push(ms); now += ms; }, slept };
}

const analyses = (...revisions: string[]) => ({ status: 200, body: { analyses: revisions.map((revision, index) => ({ key: `k${index}`, date: '2026-12-22T01:00:00+0000', projectVersion: revision, revision })) } });

describe('analysisFor', () => {
  test('finds an analysis that appears on the third poll, asking anonymously, with no branch', async () => {
    const clock = fakeClock();
    const http = stub([analyses(OTHER), analyses(OTHER), analyses(SHA, OTHER)]);
    const client = createSonarClient({ fetch: http.fetch, now: clock.now, sleep: clock.sleep });
    const found = await client.analysisFor(KEY, SHA, { stopAt: clock.start + 3_600_000 });
    assert.ok(found.ok);
    assert.deepEqual(found.value, { key: 'k0', date: '2026-12-22T01:00:00+0000', revision: SHA, projectVersion: SHA });
    assert.equal(http.urls.length, 3);
    assert.deepEqual(clock.slept, [15_000, 15_000]);
    const [first] = http.urls;
    assert.equal(first?.origin, SONAR_BASE_URL);
    assert.equal(first?.pathname, '/api/project_analyses/search');
    assert.equal(first?.searchParams.get('project'), KEY);
    assert.equal(first?.searchParams.has('branch'), false);
    assert.equal(first?.searchParams.get('ps'), '20');
    for (const headers of http.headers) assert.ok(!Object.keys(headers).some((name) => /authorization|token/i.test(name)));
  });

  test('an analysis that never appears is a timeout at the deadline, and no sleep goes past it', async () => {
    const clock = fakeClock();
    const client = createSonarClient({ fetch: stub([analyses(OTHER)]).fetch, now: clock.now, sleep: clock.sleep });
    const result = await client.analysisFor(KEY, SHA, { stopAt: clock.start + 3_600_000, deadlineMs: 40_000 });
    assert.ok(!result.ok && result.kind === 'timeout');
    assert.match(result.detail, /no analysis of aaaaaaa on the main branch of egbujor-emmanuel_json-schema appeared before the deadline/);
    assert.deepEqual(clock.slept, [15_000, 15_000, 10_000]);
    assert.equal(clock.now(), clock.start + 40_000);
  });

  test('a newer analysis than the fix head at the top of the list means the main branch moved on', async () => {
    const clock = fakeClock();
    const http = stub([analyses(OTHER, SHA)]);
    const result = await createSonarClient({ fetch: http.fetch, now: clock.now, sleep: clock.sleep }).analysisFor(KEY, SHA, { stopAt: clock.start + 600_000 });
    assert.deepEqual(result, { ok: false, kind: 'http', detail: 'the main branch moved on past aaaaaaa: its gate no longer describes this fix' });
    assert.deepEqual(clock.slept, []);
    assert.equal(http.urls.length, 1);
  });

  test('the night stop time ends the wait before the deadline', async () => {
    const clock = fakeClock();
    const client = createSonarClient({ fetch: stub([analyses()]).fetch, now: clock.now, sleep: clock.sleep });
    const result = await client.analysisFor(KEY, SHA, { stopAt: clock.start + 20_000, intervalMs: 8000 });
    assert.ok(!result.ok && result.kind === 'timeout');
    assert.equal(clock.slept.reduce((sum, ms) => sum + ms, 0), 20_000);
  });

  test('HTTP 404 and 5xx mean not there yet (the branch appears with its first analysis); the timeout names the last answer', async () => {
    const clock = fakeClock();
    const http = stub([{ status: 404 }, { status: 503 }, analyses(SHA)]);
    const client = createSonarClient({ fetch: http.fetch, now: clock.now, sleep: clock.sleep });
    assert.ok((await client.analysisFor(KEY, SHA, { stopAt: clock.start + 600_000 })).ok);
    const never = createSonarClient({ fetch: stub([{ status: 404 }]).fetch, now: clock.now, sleep: clock.sleep });
    const timeout = await never.analysisFor(KEY, SHA, { stopAt: clock.now() + 60_000 });
    assert.ok(!timeout.ok && timeout.kind === 'timeout');
    assert.match(timeout.detail, /the last answer was HTTP 404/);
  });

  test('other HTTP errors and unreadable answers end the wait at once', async () => {
    const clock = fakeClock();
    const denied = await createSonarClient({ fetch: stub([{ status: 403 }]).fetch, now: clock.now, sleep: clock.sleep }).analysisFor(KEY, SHA, { stopAt: clock.start + 600_000 });
    assert.deepEqual(denied, { ok: false, kind: 'http', status: 403, detail: 'HTTP 403' });
    const torn = await createSonarClient({ fetch: stub([{ raw: '{not json' }]).fetch, now: clock.now, sleep: clock.sleep }).analysisFor(KEY, SHA, { stopAt: clock.start + 600_000 });
    assert.ok(!torn.ok && torn.kind === 'invalid-response');
    assert.deepEqual(clock.slept, []);
  });

  test('a network failure is retried after 30, 60 and 120 seconds, then returned as a network error', async () => {
    const clock = fakeClock();
    const down = new TypeError('fetch failed');
    const recovering = stub([down, down, down, analyses(SHA)]);
    const ok = await createSonarClient({ fetch: recovering.fetch, now: clock.now, sleep: clock.sleep }).analysisFor(KEY, SHA, { stopAt: clock.start + 3_600_000 });
    assert.ok(ok.ok);
    assert.deepEqual(clock.slept, [30_000, 60_000, 120_000]);
    const dead = fakeClock();
    const stillDown = stub([down]);
    const failed = await createSonarClient({ fetch: stillDown.fetch, now: dead.now, sleep: dead.sleep }).analysisFor(KEY, SHA, { stopAt: dead.start + 3_600_000 });
    assert.ok(!failed.ok && failed.kind === 'network');
    assert.equal(failed.detail, 'fetch failed');
    assert.equal(stillDown.urls.length, 4);
    assert.deepEqual(dead.slept, [30_000, 60_000, 120_000]);
  });
});

describe('gate, issues and project', () => {
  test('gate returns the status and each failed condition with its metric, value and limit', async () => {
    const body = { projectStatus: { status: 'ERROR', conditions: [{ status: 'ERROR', metricKey: 'new_reliability_rating', comparator: 'GT', errorThreshold: '1', actualValue: '3' }, { status: 'OK', metricKey: 'new_coverage', comparator: 'LT', errorThreshold: '80', actualValue: '91.2' }, { nonsense: true }] } };
    const http = stub([{ body }]);
    const gate = await createSonarClient({ fetch: http.fetch }).gate(KEY);
    assert.ok(gate.ok);
    assert.equal(gate.value.status, 'ERROR');
    assert.deepEqual(gate.value.conditions, [
      { metric: 'new_reliability_rating', status: 'ERROR', actual: '3', threshold: '1', comparator: 'GT' },
      { metric: 'new_coverage', status: 'OK', actual: '91.2', threshold: '80', comparator: 'LT' },
    ]);
    assert.equal(http.urls[0]?.pathname, '/api/qualitygates/project_status');
    assert.equal(http.urls[0]?.searchParams.get('projectKey'), KEY);
    assert.equal(http.urls[0]?.searchParams.has('branch'), false);
  });

  test('gate says whether the project has a new-code period: `periods`, the older `period`, or none', async () => {
    const read = async (projectStatus: object) => {
      const gate = await createSonarClient({ fetch: stub([{ body: { projectStatus } }]).fetch }).gate(KEY);
      assert.ok(gate.ok);
      return gate.value.hasNewCodePeriod;
    };
    assert.equal(await read({ status: 'OK', periods: [{ index: 1, mode: 'PREVIOUS_VERSION' }] }), true);
    assert.equal(await read({ status: 'OK', period: { mode: 'days', date: '2026-01-01' } }), true);
    assert.equal(await read({ status: 'NONE', conditions: [], periods: [] }), false);
    assert.equal(await read({ status: 'NONE', period: {} }), false);
    assert.equal(await read({ status: 'NONE' }), false);
  });

  test('newIssues keeps the creation date SonarQube sends, and leaves it out when there is none or it is no string', async () => {
    const body = { issues: [
      { rule: 'r1', component: `${KEY}:a.ts`, message: 'm', creationDate: '2021-01-01T13:00:56+0000' },
      { rule: 'r2', component: `${KEY}:b.ts`, message: 'm' },
      { rule: 'r3', component: `${KEY}:c.ts`, message: 'm', creationDate: 5 },
    ] };
    const found = await createSonarClient({ fetch: stub([{ body }]).fetch }).newIssues(KEY);
    assert.ok(found.ok);
    assert.deepEqual(found.value.issues.map((issue) => issue.creationDate), ['2021-01-01T13:00:56+0000', undefined, undefined]);
    assert.equal('creationDate' in (found.value.issues[1] ?? {}), false);
  });

  test('HTTP 404 is a typed error, never a throw; an answer with no status is invalid', async () => {
    const missing = await createSonarClient({ fetch: stub([{ status: 404, body: { errors: [{ msg: 'nope' }] } }]).fetch }).gate(KEY);
    assert.deepEqual(missing, { ok: false, kind: 'not-found', status: 404, detail: 'HTTP 404' });
    const odd = await createSonarClient({ fetch: stub([{ body: { projectStatus: {} } }]).fetch }).gate(KEY);
    assert.ok(!odd.ok && odd.kind === 'invalid-response');
    const server = await createSonarClient({ fetch: stub([{ status: 500 }]).fetch }).newIssues(KEY);
    assert.ok(!server.ok && server.kind === 'http' && server.status === 500);
  });

  test('newIssues asks for the unresolved issues of the new code and reduces each component to its path', async () => {
    const body = { paging: { total: 3 }, issues: [
      { rule: 'typescript:S1', severity: 'MAJOR', type: 'BUG', component: `${KEY}:src/a/b.ts`, line: 12, message: 'Fix this' },
      { rule: 'typescript:S2', severity: 'MINOR', type: 'CODE_SMELL', component: 'other:lib/c.ts', message: 'No line' },
      { severity: 'MINOR' },
    ] };
    const http = stub([{ body }]);
    const found = await createSonarClient({ fetch: http.fetch }).newIssues(KEY);
    assert.ok(found.ok);
    assert.equal(found.value.total, 3);
    assert.deepEqual(found.value.issues, [
      { rule: 'typescript:S1', severity: 'MAJOR', type: 'BUG', path: 'src/a/b.ts', line: 12, message: 'Fix this' },
      { rule: 'typescript:S2', severity: 'MINOR', type: 'CODE_SMELL', path: 'lib/c.ts', message: 'No line' },
    ]);
    const query = http.urls[0]?.searchParams;
    assert.equal(http.urls[0]?.pathname, '/api/issues/search');
    assert.deepEqual([query?.get('componentKeys'), query?.get('inNewCodePeriod'), query?.get('resolved'), query?.get('ps')], [KEY, 'true', 'false', '100']);
    assert.equal(query?.has('branch'), false);
    const none = await createSonarClient({ fetch: stub([{ body: { issues: [] } }]).fetch }).newIssues(KEY);
    assert.ok(none.ok && none.value.total === 0);
    const bad = await createSonarClient({ fetch: stub([{ body: [] }]).fetch }).newIssues(KEY);
    assert.ok(!bad.ok && bad.kind === 'invalid-response');
  });

  test('project answers for an existing and a missing project; the base URL can be overridden', async () => {
    const http = stub([{ body: { component: { key: KEY } } }, { status: 404 }]);
    const client = createSonarClient({ fetch: http.fetch, baseUrl: 'http://127.0.0.1:9/ignored/path' });
    assert.equal(client.baseUrl, 'http://127.0.0.1:9');
    assert.deepEqual(await client.project(KEY), { ok: true, value: { key: KEY } });
    const missing = await client.project('nope');
    assert.ok(!missing.ok && missing.kind === 'not-found');
    assert.equal(http.urls[0]?.href, `http://127.0.0.1:9/api/components/show?component=${KEY}`);
  });

  test('mainBranch returns the name of the branch with isMain, from the public branches list with no branch or token', async () => {
    const branches = [{ name: 'winshift/c-1', isMain: false }, { name: 'master', isMain: true, type: 'LONG' }];
    const http = stub([{ body: { branches } }]);
    assert.deepEqual(await createSonarClient({ fetch: http.fetch }).mainBranch(KEY), { ok: true, value: 'master' });
    assert.equal(http.urls[0]?.pathname, '/api/project_branches/list');
    assert.equal(http.urls[0]?.searchParams.get('project'), KEY);
    assert.equal(http.urls[0]?.searchParams.has('branch'), false);
    for (const headers of http.headers) assert.ok(!Object.keys(headers).some((name) => /authorization|token/i.test(name)));
  });

  test('mainBranch refuses an answer with no main branch or an invalid name, and returns HTTP errors as they are', async () => {
    const invalid = (body: unknown) => createSonarClient({ fetch: stub([{ body }]).fetch }).mainBranch(KEY);
    for (const body of [{ branches: [{ name: 'x', isMain: false }] }, { branches: [] }, { branches: [{ name: 'a b;c', isMain: true }] }, { branches: [{ name: 7, isMain: true }] }, { branches: [{ isMain: true }] }, { branches: [null, 'x'] }, {}, []]) {
      const result = await invalid(body);
      assert.ok(!result.ok && result.kind === 'invalid-response', JSON.stringify(body));
    }
    const missing = await createSonarClient({ fetch: stub([{ status: 404 }]).fetch }).mainBranch(KEY);
    assert.deepEqual(missing, { ok: false, kind: 'not-found', status: 404, detail: 'HTTP 404' });
  });

  test('a retry never waits past `until`, and a request that times out is a network error', async () => {
    const clock = fakeClock();
    const http = stub([new DOMException('timed out', 'TimeoutError')]);
    const client = createSonarClient({ fetch: http.fetch, now: clock.now, sleep: clock.sleep });
    const result = await client.gate(KEY, clock.start + 10_000);
    assert.ok(!result.ok && result.kind === 'network');
    assert.deepEqual(clock.slept, []);
    const none = createSonarClient({ fetch: http.fetch, retryWaitsSeconds: [] });
    assert.equal(((await none.project(KEY)) as { kind: string }).kind, 'network');
  });

  test('projectUrl encodes the key, has no branch and never builds a file path', () => {
    const client = createSonarClient();
    assert.equal(client.projectUrl(KEY), `https://sonarcloud.io/dashboard?id=${KEY}`);
    assert.equal(client.projectUrl('a b:c'), 'https://sonarcloud.io/dashboard?id=a+b%3Ac');
  });
});
