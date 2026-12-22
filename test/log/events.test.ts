import assert from 'node:assert/strict';
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { createRunLog, redact, summarize } from '../../src/log/events.ts';
import { createRedactor } from '../../src/util/redact.ts';

const dirs: string[] = [];
after(() => {
  for (const dir of dirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});
function tempRunDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'winshift-log-'));
  dirs.push(dir);
  return join(dir, 'runs', 'today');
}
const lines = (file: string): string[] => readFileSync(file, 'utf8').split('\n').filter((line) => line !== '');

test('event appends a readable line and a JSON record with increasing seq', () => {
  const runDir = tempRunDir();
  const log = createRunLog(runDir);
  const first = log.event('step.started', { step: 'reproduce', attempt: 1 });
  const second = log.event('step.finished', { step: 'reproduce', nodes: ['a', 'b'] });
  assert.deepEqual([first.seq, second.seq], [1, 2]);
  const records = lines(join(runDir, 'events.jsonl')).map((line) => JSON.parse(line));
  assert.equal(records[0].kind, 'step.started');
  assert.equal(records[0].step, 'reproduce');
  assert.deepEqual(records[1].nodes, ['a', 'b']);
  const night = lines(join(runDir, 'night.log'));
  assert.match(night[0] ?? '', /^\d{4}-\d\d-\d\dT[\d:.]+Z step\.started step=reproduce attempt=1$/);
  assert.match(night[1] ?? '', / step\.finished step=reproduce nodes=\[a,b\]$/);
});

test('seq continues after a restart', () => {
  const runDir = tempRunDir();
  createRunLog(runDir).event('one');
  createRunLog(runDir).event('two');
  assert.equal(createRunLog(runDir).event('three').seq, 3);
});

test('a torn last line from a kill is skipped and the next append starts on a fresh line', () => {
  const runDir = tempRunDir();
  const log = createRunLog(runDir);
  log.event('one');
  log.event('two');
  appendFileSync(join(runDir, 'events.jsonl'), '{"ts":"x","seq":3,"ki');
  appendFileSync(join(runDir, 'night.log'), 'torn night line');
  const record = createRunLog(runDir).event('three');
  assert.equal(record.seq, 3);
  const text = readFileSync(join(runDir, 'events.jsonl'), 'utf8');
  assert.equal(JSON.parse(lines(join(runDir, 'events.jsonl')).at(-1) ?? '').seq, 3);
  assert.ok(text.endsWith('\n'));
  assert.ok(lines(join(runDir, 'night.log')).at(-1)?.includes(' three'));
});

test('an empty or garbage events file starts at 1', () => {
  const runDir = tempRunDir();
  createRunLog(runDir);
  writeFileSync(join(runDir, 'events.jsonl'), 'not json\n');
  assert.equal(createRunLog(runDir).event('first').seq, 1);
});

test('fields named like secrets are dropped at every depth, in both files', () => {
  const runDir = tempRunDir();
  const log = createRunLog(runDir);
  log.event('auth.checked', {
    apiKey: 'sk-1',
    GITHUB_TOKEN: 'ghp-2',
    client_secret: 's',
    Password: 'p',
    user: 'ada',
    nested: { sonarToken: 'x', ok: true, list: [{ secretValue: 1, n: 2 }] },
  });
  const raw = readFileSync(join(runDir, 'events.jsonl'), 'utf8') + readFileSync(join(runDir, 'night.log'), 'utf8');
  for (const leaked of ['sk-1', 'ghp-2', 'sonarToken', 'secretValue', 'Password', 'client_secret']) {
    assert.ok(!raw.includes(leaked), `${leaked} must not be logged`);
  }
  const record = JSON.parse(lines(join(runDir, 'events.jsonl'))[0] ?? '');
  assert.deepEqual(record.nested, { ok: true, list: [{ n: 2 }] });
  assert.equal(record.user, 'ada');
});

test('the profile and temp directories are redacted in both files, at every depth', () => {
  const home = 'C:\\Users\\User Name';
  const redactText = createRedactor({ home, tmp: `${home}\\AppData\\Local\\Temp`, realpath: (path) => path });
  const runDir = tempRunDir();
  const record = createRunLog(runDir, redactText).event('step.failed', { cwd: `${home}\\proj`, nested: { list: [`${home}\\AppData\\Local\\Temp\\x`] }, error: new Error(`EBUSY ${home}\\a`), count: 2 });
  const raw = readFileSync(join(runDir, 'events.jsonl'), 'utf8') + readFileSync(join(runDir, 'night.log'), 'utf8');
  assert.ok(!raw.includes('User Name') && !raw.includes('Users'), raw);
  assert.equal(record.cwd, '<HOME>\\proj');
  assert.deepEqual(record.nested, { list: ['<TMP>\\x'] });
  assert.equal(record.count, 2);
  assert.match(raw, /cwd=<HOME>\\proj/);
});

test('the default writer redacts this machine\'s home directory', () => {
  const runDir = tempRunDir();
  createRunLog(runDir).event('where', { path: join(homedir(), 'proj') });
  assert.ok(!readFileSync(join(runDir, 'events.jsonl'), 'utf8').includes(JSON.stringify(homedir()).slice(1, -1)));
});

test('caller data cannot overwrite ts, seq or kind', () => {
  const log = createRunLog(tempRunDir());
  const record = log.event('real.kind', { seq: 99, kind: 'fake', ts: 'never', extra: 1 });
  assert.equal(record.seq, 1);
  assert.equal(record.kind, 'real.kind');
  assert.notEqual(record.ts, 'never');
  assert.equal(record.extra, 1);
});

test('an invalid kind is rejected', () => {
  const log = createRunLog(tempRunDir());
  assert.throws(() => log.event('has space'), /invalid event kind/);
  assert.throws(() => log.event(''), /invalid event kind/);
});

test('summarize flattens newlines and truncates long values; redact handles errors, bigint and depth', () => {
  assert.equal(summarize({ a: 'x\ny', b: null, c: { skipped: 1 } }), 'a=x y b=null');
  assert.ok(summarize({ long: 'z'.repeat(500) }).length <= 200);
  assert.deepEqual(redact(new Error('boom')), { name: 'Error', message: 'boom' });
  assert.equal(redact(5n), '5');
  let deep: unknown = { leaf: 1 };
  for (let i = 0; i < 12; i += 1) {
    deep = { next: deep };
  }
  assert.ok(JSON.stringify(redact(deep)).includes('[truncated]'));
});
