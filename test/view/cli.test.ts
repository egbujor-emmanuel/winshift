import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import { parseViewArgs, viewCommand } from '../../src/cli/view.ts';
import { run, usage } from '../../src/cli/main.ts';
import { takeLines } from '../../src/view/follow.ts';
import { openBrowser } from '../../src/view/open.ts';

const EVENT = '{"ts":"2026-12-22T20:00:00.000Z","seq":1,"kind":"night.start","date":"2026-12-22","hours":1}\n';
const dirs: string[] = [];
after(async () => {
  for (const dir of dirs) await rm(dir, { recursive: true, force: true });
});

async function work(dates: string[] = ['2026-12-21', '2026-12-22']): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'winshift-viewcli-'));
  dirs.push(dir);
  for (const date of dates) {
    await mkdir(join(dir, 'runs', date), { recursive: true });
    await writeFile(join(dir, 'runs', date, 'events.jsonl'), EVENT);
  }
  return dir;
}

describe('parseViewArgs', () => {
  test('defaults, every flag, and the errors', () => {
    assert.deepEqual(parseViewArgs([]), { port: 4646, open: false });
    assert.deepEqual(parseViewArgs(['--date', '2026-12-22', '--port', '0', '--open']), { date: '2026-12-22', port: 0, open: true });
    assert.deepEqual(parseViewArgs(['--run', 'x', '--static', 'out.html']), { run: 'x', port: 4646, open: false, static: 'out.html' });
    for (const [args, message] of [
      [['--nope'], /unknown option/],
      [['--date'], /needs a value/],
      [['--date', '--open'], /needs a value/],
      [['--port', '1', '--port', '2'], /twice/],
      [['--port', '70000'], /--port must be/],
      [['--port', 'abc'], /--port must be/],
      [['--date', 'nope'], /YYYY-MM-DD/],
      [['--date', '2026-12-22', '--run', 'x'], /not both/],
      [['--static', 'o.html', '--open'], /cannot be combined/],
    ] as const) assert.match(String(parseViewArgs(args)), message, args.join(' '));
  });
});

describe('viewCommand', () => {
  test('serves the newest night, prints the address, and stops when told to', async () => {
    const dir = await work();
    const lines: string[] = [];
    let stop = (): void => undefined;
    const stopped = new Promise<void>((resolve) => (stop = resolve));
    let port = 0;
    const result = await viewCommand(['--port', '0'], dir, { write: (text) => lines.push(text), stop: stopped, onListening: (server) => { port = server.port; setTimeout(stop, 20); } });
    assert.equal(result.code, 0, result.stderr);
    assert.match(lines.join(''), new RegExp(`^WinShift view: http://127\\.0\\.0\\.1:${port}/  \\(watching .*2026-12-22\\)\\n$`));
    assert.ok(!lines.join('').includes('2026-12-21'));
  });

  test('--date picks that night, --open asks the browser, and a platform without one says so', async () => {
    const dir = await work();
    const opened: string[] = [];
    const lines: string[] = [];
    const base = { write: (text: string) => lines.push(text), stop: Promise.resolve() };
    assert.equal((await viewCommand(['--date', '2026-12-21', '--port', '0', '--open'], dir, { ...base, open: (url) => (opened.push(url), true) })).code, 0);
    assert.match(lines.join(''), /2026-12-21/);
    assert.equal(opened.length, 1);
    lines.length = 0;
    await viewCommand(['--port', '0', '--open'], dir, { ...base, open: () => false });
    assert.match(lines.join(''), /--open only works on Windows/);
  });

  test('a night with no events file yet can still be watched; no night at all is an error', async () => {
    const dir = await work([]);
    assert.equal((await viewCommand(['--date', '2026-12-22', '--port', '0'], dir, { write: () => undefined, stop: Promise.resolve() })).code, 0);
    const none = await viewCommand([], dir, { write: () => undefined, stop: Promise.resolve() });
    assert.equal(none.code, 2);
    assert.match(none.stderr, /no night has been logged/);
    assert.equal((await run(['view', '--bogus'])).code, 2);
    assert.match(usage(), /view \[--date/);
  });

  test('--static writes the replay file, and says when there is nothing to replay', async () => {
    const dir = await work();
    const ok = await viewCommand(['--static', 'out/view.html', '--date', '2026-12-22'], dir);
    assert.equal(ok.code, 0, ok.stderr);
    assert.match(ok.stdout, /\(1 events\)/);
    assert.ok((await readFile(join(dir, 'out', 'view.html'), 'utf8')).includes('id="winshift-events"'));
    const empty = await viewCommand(['--static', 'x.html', '--date', '2026-01-01'], dir);
    assert.equal(empty.code, 2);
    assert.match(empty.stderr, /no events/);
  });

  test('a port in use fails with a clear message', async () => {
    const dir = await work();
    let taken = 0;
    let stop = (): void => undefined;
    const first = viewCommand(['--port', '0'], dir, { write: () => undefined, stop: new Promise<void>((resolve) => (stop = resolve)), onListening: (server) => (taken = server.port) });
    while (taken === 0) await new Promise((resolve) => setTimeout(resolve, 5));
    const second = await viewCommand(['--port', String(taken)], dir, { write: () => undefined, stop: Promise.resolve() });
    assert.equal(second.code, 2);
    assert.match(second.stderr, /already in use/);
    stop();
    await first;
  });
});

test('openBrowser runs cmd /c start "" <url> through an argument array on Windows only, and only for the local address', () => {
  const calls: Array<{ file: string; args: string[] }> = [];
  const exec = (file: string, args: string[]): void => void calls.push({ file, args });
  assert.equal(openBrowser('http://127.0.0.1:4646/', 'linux', exec), false);
  assert.equal(calls.length, 0);
  assert.equal(openBrowser('http://127.0.0.1:4646/', 'win32', exec), true);
  assert.match(calls[0]?.file ?? '', /cmd\.exe$/i);
  assert.deepEqual(calls[0]?.args, ['/c', 'start', '', 'http://127.0.0.1:4646/']);
  assert.throws(() => openBrowser('http://evil.example/&calc', 'win32', exec), /refusing/);
});

test('takeLines holds back the partial last line and drops blank lines and carriage returns', () => {
  assert.deepEqual(takeLines('', 'a\r\n\nb\npar'), { lines: ['a', 'b'], rest: 'par' });
  assert.deepEqual(takeLines('par', 'tial\n'), { lines: ['partial'], rest: '' });
});
