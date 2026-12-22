import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { renderHtml, escapeHtml } from '../../src/report/html.ts';
import { renderMarkdown } from '../../src/report/markdown.ts';
import { buildMinimalReport } from '../../src/report/minimal.ts';
import { groupClusters, safeUrl, text, totalsLine } from '../../src/report/summary.ts';
import { writeReport } from '../../src/report/write.ts';

const EVENTS = [
  { kind: 'night.start', ts: '2026-12-22T01:00:00Z', seq: 1 },
  { kind: 'prepare.done', repo: 'o/r', sha: 'abc123', seq: 2 },
  { kind: 'intake.done', repo: 'o/r', status: 'completed', total: 10, passed: 7, failed: 3, skipped: 0, seq: 3 },
  { kind: 'flaky.done', repo: 'o/r', failures: 3, deterministic: 2, flaky: 1, flakyTests: ['a.js :: flaky one (passed on rerun)'], seq: 4 },
  { kind: 'witness.done', repo: 'o/r', runId: 77, conclusion: 'success', windowsOnly: 2, failsEverywhere: 0, seq: 5 },
  { kind: 'cluster.result', repo: 'o/r', clusterId: 'c-1', cls: 'PATH_SEPARATOR', evidence: 'expected a/b <script>alert(1)</script>', tests: ['a.js :: x'], status: 'accepted', detail: 'accepted after 1 round(s)', costMicros: 2500, sessionId: 's-1', seq: 6 },
  { kind: 'cluster.result', repo: 'o/r', clusterId: 'c-2', cls: 'FILE_LOCK', evidence: 'EBUSY', status: 'needs-human', detail: 'still rejected', costMicros: 100, seq: 7 },
  { kind: 'pr.opened', repo: 'o/r', clusterId: 'c-1', url: 'https://github.com/bot/r/pull/3', number: 3, seq: 8 },
  { kind: 'pr.opened', repo: 'o/r', clusterId: 'c-9', url: 'javascript:alert(1)', number: 4, seq: 9 },
  { kind: 'quota.sleep', ts: '2026-12-22T02:00:00Z', clusterId: 'c-2', sleepUntil: '2026-12-22T03:00:00Z', seq: 10 },
  { kind: 'step.failed', repo: 'o/r', step: 'reporter', error: 'boom', seq: 11 },
];

test('Markdown holds the summary, per-patient details, cost per cluster and the timeline', () => {
  const md = renderMarkdown(buildMinimalReport('2026-12-22', EVENTS));
  for (const part of ['# WinShift morning report 2026-12-22', 'Fixed, proven on both platforms', 'https://github.com/bot/r/pull/3', 'Needs you', 'FILE_LOCK', 'completed: total 10, passed 7, failed 3, skipped 0', 'flaky one', '$0.0025', '## Timeline', 'quota.sleep', 'FAILED step reporter: boom', 'Linux witness: run 77']) {
    assert.ok(md.includes(part), part);
  }
});

test('HTML is one static page: inline CSS, no script, every value escaped', () => {
  const html = renderHtml(buildMinimalReport('2026-12-22', EVENTS));
  assert.match(html, /<meta name="viewport"/);
  assert.match(html, /<style>/);
  assert.doesNotMatch(html, /<script/i);
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(html.includes('<a href="https://github.com/bot/r/pull/3">'));
  assert.doesNotMatch(html, /href="javascript:/);
  assert.equal(escapeHtml(`<&>"'`), '&lt;&amp;&gt;&quot;&#39;');
});

test('helpers group clusters, vet links and tolerate odd values', () => {
  const groups = groupClusters(buildMinimalReport('d', EVENTS));
  assert.deepEqual([groups.fixed.length, groups.needsHuman.length, groups.other.length], [1, 1, 0]);
  assert.equal(groups.fixed[0]?.prUrl, 'https://github.com/bot/r/pull/3');
  assert.equal(safeUrl('javascript:alert(1)'), undefined);
  assert.equal(text(undefined), '');
  assert.equal(text({ a: 1 }), '{"a":1}');
  assert.equal(text('x'.repeat(10), 5), 'xx...');
  assert.equal(totalsLine(undefined), 'no Windows run recorded');
});

test('writeReport leaves the profile directory out of report.md, report.html and report.json', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'winshift-render-'));
  try {
    const home = homedir();
    const event = { kind: 'cluster.result', repo: 'o/r', clusterId: 'c-1', cls: 'FILE_LOCK', evidence: `locked ${join(home, 'proj', 'a.txt')}`, status: 'needs-human', detail: `see ${home}`, costMicros: 1, seq: 1 };
    await writeFile(join(dir, 'events.jsonl'), `${JSON.stringify(event)}\n`);
    const files = await writeReport(dir, '2026-12-22');
    for (const file of [files.markdown, files.html, files.json]) {
      const written = readFileSync(file, 'utf8');
      assert.ok(!written.includes(home) && !written.includes(JSON.stringify(home).slice(1, -1)), file);
      assert.ok(written.includes('<HOME>') || written.includes('&lt;HOME&gt;'), file);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('writeReport writes report.md, report.html and report.json from events.jsonl only', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'winshift-render-'));
  try {
    await writeFile(join(dir, 'events.jsonl'), `${EVENTS.map((event) => JSON.stringify(event)).join('\n')}\n{"kind":"clu`);
    const files = await writeReport(dir, '2026-12-22');
    assert.match(readFileSync(files.markdown, 'utf8'), /morning report 2026-12-22/);
    assert.match(readFileSync(files.html, 'utf8'), /<!doctype html>/);
    const json = JSON.parse(readFileSync(files.json, 'utf8')) as { patients: Array<{ pullRequests: unknown[] }> };
    assert.equal(json.patients[0]?.pullRequests.length, 2);
    await assert.rejects(writeReport(join(dir, 'none'), '2026-12-22'), /nothing to report/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
