import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderHtml } from '../../src/report/html.ts';
import { renderMarkdown } from '../../src/report/markdown.ts';
import { buildMinimalReport } from '../../src/report/minimal.ts';
import { rejectedOnlyBySonar, sonarOf, sonarText } from '../../src/report/summary.ts';
import type { ClusterEntry } from '../../src/report/minimal.ts';

const URL_OK = 'https://sonarcloud.io/dashboard?id=o_k&branch=winshift%2Fc-1';
const EVENTS = [
  { kind: 'cluster.result', repo: 'o/r', clusterId: 'c-1', cls: 'PATH_SEPARATOR', status: 'accepted', detail: 'accepted after 1 round(s)', costMicros: 1, checks: ['cluster-tests:passed', 'sonar:passed'], sonar: { status: 'passed', url: URL_OK, detail: 'quality gate OK on winshift/c-1, 0 new issues' }, seq: 1 },
  { kind: 'cluster.result', repo: 'o/r', clusterId: 'c-2', cls: 'FILE_LOCK', status: 'needs-human', detail: 'still rejected after 2 rounds of feedback', costMicros: 1, checks: ['cluster-tests:passed', 'full-suite:passed', 'sonar:failed'], sonar: { status: 'failed', url: 'javascript:alert(1)', detail: 'quality gate ERROR on winshift/c-2, 2 new issues <b>' }, seq: 2 },
  { kind: 'cluster.result', repo: 'o/r', clusterId: 'c-3', cls: 'OTHER', status: 'needs-human', detail: 'still rejected after 2 rounds of feedback', costMicros: 1, checks: ['cluster-tests:failed', 'sonar:skipped'], sonar: { status: 'skipped' }, seq: 3 },
  { kind: 'cluster.result', repo: 'o/r', clusterId: 'c-4', cls: 'OTHER', status: 'needs-human', detail: 'rejected twice', costMicros: 1, checks: ['full-suite:failed', 'sonar:failed'], sonar: { status: 'failed', detail: 'gate ERROR' }, seq: 4 },
  { kind: 'cluster.result', repo: 'o/r', clusterId: 'c-5', cls: 'OTHER', status: 'needs-human', detail: 'no inspection', costMicros: 1, seq: 5 },
];

test('report.json keeps the gate of each cluster', () => {
  const report = buildMinimalReport('2026-12-22', EVENTS);
  const [first] = report.patients[0]?.clusters ?? [];
  assert.deepEqual(first?.sonar, { status: 'passed', url: URL_OK, detail: 'quality gate OK on winshift/c-1, 0 new issues' });
  assert.equal(report.patients[0]?.clusters[4]?.sonar, undefined);
});

test('report.md shows the gate per cluster with its link, and "Needs you" says when SonarQube alone rejected the cluster', () => {
  const md = renderMarkdown(buildMinimalReport('2026-12-22', EVENTS));
  assert.ok(md.includes(`  - SonarQube gate: passed - quality gate OK on winshift/c-1, 0 new issues - ${URL_OK}`));
  assert.ok(md.includes('  - SonarQube gate: failed - quality gate ERROR on winshift/c-2, 2 new issues <b> - javascript:alert(1)'), 'the Markdown report only prints text');
  assert.ok(md.includes('  - SonarQube gate: skipped\n'));
  const needs = md.split('### Needs you')[1]?.split('### Deferred')[0] ?? '';
  assert.match(needs, /`c-2` FILE_LOCK: still rejected after 2 rounds of feedback \[rejected only by SonarQube: quality gate ERROR on winshift\/c-2, 2 new issues <b>\]/);
  for (const other of ['c-3', 'c-4', 'c-5']) {
    const line = needs.split('\n').find((row) => row.includes(`\`${other}\``));
    assert.ok(line !== undefined && !line.includes('rejected only by SonarQube'), other);
  }
});

test('report.html shows the gate, links only web addresses and escapes the text', () => {
  const html = renderHtml(buildMinimalReport('2026-12-22', EVENTS));
  const escaped = URL_OK.replaceAll('&', '&amp;');
  assert.ok(html.includes(`<li>SonarQube gate: passed - quality gate OK on winshift/c-1, 0 new issues - <a href="${escaped}">${escaped}</a></li>`));
  assert.ok(html.includes('quality gate ERROR on winshift/c-2, 2 new issues &lt;b&gt;'));
  assert.doesNotMatch(html, /href="javascript:/);
  assert.ok(html.includes('[rejected only by SonarQube: quality gate ERROR on winshift/c-2, 2 new issues &lt;b&gt;]'));
  assert.ok(html.includes('<li>SonarQube gate: skipped</li>'));
});

test('the helpers read only a well-formed gate', () => {
  const entry = (extra: Partial<ClusterEntry>): ClusterEntry => ({ clusterId: 'c', status: 'needs-human', costMicros: 0, ...extra });
  assert.equal(sonarOf(entry({})), undefined);
  assert.equal(sonarOf(entry({ sonar: 'not-run' })), undefined);
  assert.equal(sonarOf(entry({ sonar: null })), undefined);
  assert.equal(sonarOf(entry({ sonar: { status: 3 } })), undefined);
  assert.deepEqual(sonarOf(entry({ sonar: { status: 'passed', url: 4, detail: 5 } })), { status: 'passed' });
  assert.equal(sonarText({ status: 'failed', detail: 'x' }), 'failed - x');
  assert.equal(rejectedOnlyBySonar(entry({ status: 'accepted', sonar: { status: 'failed' }, checks: ['sonar:failed'] })), undefined);
  assert.equal(rejectedOnlyBySonar(entry({ sonar: { status: 'failed' }, checks: ['sonar:failed'] })), 'rejected only by SonarQube: the quality gate failed');
  assert.equal(rejectedOnlyBySonar(entry({ sonar: { status: 'passed' }, checks: ['sonar:passed'] })), undefined);
});
