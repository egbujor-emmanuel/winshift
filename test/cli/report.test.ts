import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { latestRunDate, parseReportArgs, reportCommand } from '../../src/cli/report.ts';

async function withRuns(dates: string[], body: (work: string) => Promise<void>): Promise<void> {
  const work = await mkdtemp(join(tmpdir(), 'winshift-cli-report-'));
  try {
    for (const date of dates) {
      await mkdir(join(work, 'runs', date), { recursive: true });
      await writeFile(join(work, 'runs', date, 'events.jsonl'), `${JSON.stringify({ kind: 'night.start', seq: 1 })}\n`);
    }
    await body(work);
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

test('parseReportArgs accepts no arguments or one valid --date and names every other problem', () => {
  assert.deepEqual(parseReportArgs([]), {});
  assert.deepEqual(parseReportArgs(['--date', '2026-12-22']), { date: '2026-12-22' });
  assert.match(String(parseReportArgs(['--day', 'x'])), /unknown option/);
  assert.match(String(parseReportArgs(['--date'])), /needs a value/);
  assert.match(String(parseReportArgs(['--date', '22-12-2026'])), /YYYY-MM-DD/);
  assert.match(String(parseReportArgs(['--date', '2026-12-22', 'more'])), /unexpected argument/);
});

test('report rebuilds the latest night, or the night asked for', async () => {
  await withRuns(['2026-12-20', '2026-12-21'], async (work) => {
    assert.equal(await latestRunDate(work), '2026-12-21');
    const latest = await reportCommand([], work);
    assert.equal(latest.code, 0, latest.stderr);
    assert.ok(existsSync(join(work, 'runs', '2026-12-21', 'report.md')));
    assert.ok(existsSync(join(work, 'runs', '2026-12-21', 'report.html')));
    assert.equal(existsSync(join(work, 'runs', '2026-12-20', 'report.json')), false);
    assert.equal((await reportCommand(['--date', '2026-12-20'], work)).code, 0);
    assert.ok(existsSync(join(work, 'runs', '2026-12-20', 'report.json')));
  });
});

test('report fails clearly when there is no night, no events or a bad date', async () => {
  await withRuns([], async (work) => {
    assert.equal(await latestRunDate(work), undefined);
    const none = await reportCommand([], work);
    assert.equal(none.code, 2);
    assert.match(none.stderr, /no night has been logged/);
    const missing = await reportCommand(['--date', '2026-01-01'], work);
    assert.match(missing.stderr, /nothing to report/);
    assert.equal((await reportCommand(['--date', 'nope'], work)).code, 2);
  });
});
