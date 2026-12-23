import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { nightCommand, resumeCommand } from '../../src/cli/night.ts';
import { exportRun } from '../../src/export/run-export.ts';

const DATE = '2026-12-22';
const EVENTS = '{"ts":"2026-12-22T20:00:00.000Z","seq":1,"kind":"night.start","date":"2026-12-22","hours":1}\n{"ts":"2026-12-22T20:01:00.000Z","seq":2,"kind":"step.failed","error":"C:\\\\Users\\\\Some Body\\\\x"}\n';
const redaction = { home: 'C:\\Users\\Some Body', tmp: 'C:\\Users\\Some Body\\AppData\\Local\\Temp', realpath: (path: string) => path };

async function withRun(files: Record<string, string>, body: (work: string) => Promise<void>): Promise<void> {
  const work = await mkdtemp(join(tmpdir(), 'winshift-exportview-'));
  try {
    await mkdir(join(work, 'runs', DATE), { recursive: true });
    for (const [name, text] of Object.entries(files)) await writeFile(join(work, 'runs', DATE, name), text);
    await body(work);
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

test('export writes view.html from the redacted events and lists it in EXPORT.md', async () => {
  await withRun({ 'events.jsonl': EVENTS }, async (work) => {
    const out = join(work, 'public');
    const result = await exportRun({ workDir: work, date: DATE, out, redaction });
    assert.equal(result.files, 2);
    const view = await readFile(join(out, 'view.html'), 'utf8');
    assert.ok(view.includes('id="winshift-events"'));
    const block = /<script type="application\/json" id="winshift-events">([^]*?)<\/script>/.exec(view)?.[1] ?? '';
    const events = JSON.parse(block) as Array<{ error?: string }>;
    assert.ok(events.some((event) => event.error?.includes('<HOME>')), 'an embedded event holds <HOME>');
    assert.ok(!view.includes('Some Body'), 'built from the redacted copy');
    const sha = createHash('sha256').update(view).digest('hex');
    const manifest = await readFile(join(out, 'EXPORT.md'), 'utf8');
    assert.ok(manifest.includes(`| view.html | ${sha} | ${sha} |`));
    assert.match(manifest, /Files: 2\n/);
  });
});

test('a run that already holds a view.html keeps one row for it, with the original hash', async () => {
  await withRun({ 'events.jsonl': EVENTS, 'view.html': '<html>old</html>' }, async (work) => {
    const out = join(work, 'public');
    assert.equal((await exportRun({ workDir: work, date: DATE, out, redaction })).files, 2);
    const rows = (await readFile(join(out, 'EXPORT.md'), 'utf8')).split('\n').filter((line) => line.startsWith('| view.html'));
    assert.equal(rows.length, 1);
    assert.ok(rows[0]?.includes(createHash('sha256').update('<html>old</html>').digest('hex')));
  });
});

test('a run with no events has no view.html', async () => {
  await withRun({ 'events.jsonl': '{"n":1}\n' }, async (work) => {
    assert.equal((await exportRun({ workDir: work, date: DATE, out: join(work, 'public'), redaction })).files, 1);
  });
});

test('night and resume say how to watch before they start', async () => {
  const lines: string[] = [];
  const say = (text: string): void => void lines.push(text);
  await withRun({}, async (work) => {
    const night = await nightCommand(['--hours', '1', '--patients', 'missing.json'], { workDir: work }, say);
    assert.equal(night.code, 2);
    const resume = await resumeCommand([], { workDir: work }, say);
    assert.equal(resume.code, 2);
  });
  assert.deepEqual(lines, ['Watch the night: winshift view\n', 'Watch the night: winshift view\n']);
  await nightCommand(['--hours', 'x'], undefined, say);
  assert.equal(lines.length, 2, 'bad flags print nothing');
});
