import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { exportCommand, parseExportArgs } from '../../src/cli/export.ts';
import { run } from '../../src/cli/main.ts';
import { exportRun } from '../../src/export/run-export.ts';

const HOME = 'C:\\Users\\User Name';
const realpath = (path: string): string => {
  if (path === HOME || path === `${HOME}\\AppData\\Local\\Temp`) return path;
  if (path === 'C:\\Users\\USERNA~1') return HOME;
  throw new Error(`ENOENT ${path}`);
};
const redaction = { home: HOME, tmp: `${HOME}\\AppData\\Local\\Temp`, realpath };
const DATE = '2026-12-22';

const LONG = 'C:\\Users\\User Name\\proj\\a.js';
const SHORT = 'C:\\Users\\USERNA~1\\proj\\b.js';
const ENCODED = 'file:///C:/Users/USERNA%7E1/proj/c.js';
const DOUBLED = 'C:\\\\Users\\\\User Name\\\\proj\\\\d.js';

async function withWork(body: (work: string) => Promise<void>): Promise<void> {
  const work = await mkdtemp(join(tmpdir(), 'winshift-cli-export-'));
  try {
    const run = join(work, 'runs', DATE);
    await mkdir(join(run, 'intake'), { recursive: true });
    await writeFile(join(run, 'intake', 'reporter.json'), `${JSON.stringify({ file: DOUBLED })}\n`);
    await writeFile(join(run, 'intake', 'stdout.txt'), `at ${LONG}\r\nat ${SHORT}\nclean line\n`);
    await writeFile(join(run, 'events.jsonl'), `${JSON.stringify({ url: ENCODED })}\n${JSON.stringify({ n: 2 })}`);
    await writeFile(join(run, 'blob.bin'), Buffer.from([0, 1, 2, 255, 0]));
    await body(work);
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

const sha = (data: string | Buffer): string => createHash('sha256').update(data).digest('hex');

test('export redacts every spelling in .json, .txt and .jsonl, keeps line endings and copies binary files', async () => {
  await withWork(async (work) => {
    const out = join(work, 'public');
    const result = await exportRun({ workDir: work, date: DATE, out, redaction });
    assert.equal(result.files, 4);
    const txt = await readFile(join(out, 'intake', 'stdout.txt'), 'utf8');
    assert.equal(txt, 'at <HOME>\\proj\\a.js\r\nat <HOME>\\proj\\b.js\nclean line\n');
    assert.equal(await readFile(join(out, 'intake', 'reporter.json'), 'utf8'), '{"file":"<HOME>\\\\\\\\proj\\\\\\\\d.js"}\n');
    assert.equal(await readFile(join(out, 'events.jsonl'), 'utf8'), '{"url":"file:///<HOME>/proj/c.js"}\n{"n":2}');
    assert.deepEqual([...(await readFile(join(out, 'blob.bin')))], [0, 1, 2, 255, 0]);
  });
});

test('EXPORT.md lists the file count and the hash of every original and exported file', async () => {
  await withWork(async (work) => {
    const out = join(work, 'public');
    await exportRun({ workDir: work, date: DATE, out, redaction });
    const manifest = await readFile(join(out, 'EXPORT.md'), 'utf8');
    assert.match(manifest, /redacted copy of `runs\/2026-12-22\/`/);
    assert.match(manifest, /`<HOME>`/);
    assert.match(manifest, /`<TMP>`/);
    assert.match(manifest, /Files: 4\n/);
    const rows = manifest.split('\n').filter((line) => /^\| [^|]+ \| [0-9a-f]{64} \|/.test(line));
    assert.equal(rows.length, 4);
    const blob = rows.find((row) => row.startsWith('| blob.bin |'));
    assert.equal(blob, `| blob.bin | ${sha(Buffer.from([0, 1, 2, 255, 0]))} | ${sha(Buffer.from([0, 1, 2, 255, 0]))} |`);
    const original = await readFile(join(work, 'runs', DATE, 'intake', 'stdout.txt'));
    const exported = await readFile(join(out, 'intake', 'stdout.txt'));
    const row = rows.find((line) => line.startsWith('| intake/stdout.txt |'));
    assert.equal(row, `| intake/stdout.txt | ${sha(original)} | ${sha(exported)} |`);
    assert.notEqual(sha(original), sha(exported));
  });
});

test('a redactor that does nothing fails the verify scan, names the file and line, and leaves nothing behind', async () => {
  await withWork(async (work) => {
    const out = join(work, 'public');
    await assert.rejects(
      exportRun({ workDir: work, date: DATE, out, redaction, redactor: (text) => text }),
      (error: Error) => /events\.jsonl:1: /.test(error.message) || /intake\/reporter\.json:1: /.test(error.message),
    );
    assert.equal(existsSync(join(out, 'EXPORT.md')), false);
    assert.equal(existsSync(join(out, 'intake')), false);
  });
});

test('a failure message shows the hit only in its redacted form', async () => {
  await withWork(async (work) => {
    await assert.rejects(exportRun({ workDir: work, date: DATE, out: join(work, 'public'), redaction, redactor: (text) => text }), (error: Error) => {
      assert.doesNotMatch(error.message, /User Name|USERNA/);
      assert.match(error.message, /<HOME>/);
      return true;
    });
  });
});

test('a binary file that holds a profile form fails the export', async () => {
  await withWork(async (work) => {
    await writeFile(join(work, 'runs', DATE, 'dump.bin'), Buffer.concat([Buffer.from([0, 0]), Buffer.from(`${LONG}\n`), Buffer.from([0])]));
    await assert.rejects(exportRun({ workDir: work, date: DATE, out: join(work, 'public'), redaction }), /dump\.bin:1: .*binary/);
  });
});

test('export refuses a non-empty --out, an --out inside runs/ and a missing run', async () => {
  await withWork(async (work) => {
    const full = join(work, 'full');
    await mkdir(full);
    await writeFile(join(full, 'keep.txt'), 'mine');
    await assert.rejects(exportRun({ workDir: work, date: DATE, out: full, redaction }), /is not empty/);
    assert.equal(await readFile(join(full, 'keep.txt'), 'utf8'), 'mine');
    await assert.rejects(exportRun({ workDir: work, date: DATE, out: join(work, 'runs', 'copy'), redaction }), /inside .*runs/);
    await assert.rejects(exportRun({ workDir: work, date: DATE, out: join(work, 'runs', DATE), redaction }), /inside .*runs/);
    await assert.rejects(exportRun({ workDir: work, date: '2026-01-01', out: join(work, 'x'), redaction }), /no run folder/);
    await assert.rejects(exportRun({ workDir: work, date: 'nope', out: join(work, 'x'), redaction }), /YYYY-MM-DD/);
    await mkdir(join(work, 'empty'));
    assert.equal((await exportRun({ workDir: work, date: DATE, out: join(work, 'empty'), redaction })).files, 4);
  });
});

test('parseExportArgs and the command validate their input and report success', async () => {
  assert.deepEqual(parseExportArgs(['--date', DATE, '--out', 'x']), { date: DATE, out: 'x' });
  assert.match(String(parseExportArgs([])), /are required/);
  assert.match(String(parseExportArgs(['--day', 'x'])), /unknown option/);
  assert.match(String(parseExportArgs(['--date'])), /needs a value/);
  assert.match(String(parseExportArgs(['--date', DATE, '--date', DATE])), /twice/);
  assert.match(String(parseExportArgs(['--date', 'nope', '--out', 'x'])), /YYYY-MM-DD/);
  assert.equal((await run(['export', '--date', 'nope', '--out', 'x'])).code, 2);
  await withWork(async (work) => {
    const ok = await exportCommand(['--date', DATE, '--out', 'public'], work, { redaction });
    assert.equal(ok.code, 0, ok.stderr);
    assert.match(ok.stdout, /exported 4 files from runs\/2026-12-22/);
    const again = await exportCommand(['--date', DATE, '--out', 'public'], work, { redaction });
    assert.equal(again.code, 2);
    assert.match(again.stderr, /not empty/);
  });
});
