import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { embedEvents, parseEvents, writeStaticView } from '../../src/view/static.ts';

const dirs: string[] = [];
after(async () => {
  for (const dir of dirs) await rm(dir, { recursive: true, force: true });
});

async function scratch(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'winshift-static-'));
  dirs.push(dir);
  return dir;
}

const OPEN = '<script type="application/json" id="winshift-events">';

test('writeStaticView embeds the events once, with no way to close the script tag', async () => {
  const dir = await scratch();
  const events = [{ ts: 't1', seq: 1, kind: 'night.start' }, { ts: 't2', seq: 2, kind: 'step.failed', error: '</script><script>alert(1)</script> <!-- <img src=x>' }];
  await writeFile(join(dir, 'events.jsonl'), `${events.map((event) => JSON.stringify(event)).join('\n')}\n`);
  const out = join(dir, 'sub', 'view.html');
  assert.equal(await writeStaticView(join(dir, 'events.jsonl'), out), 2);
  const html = await readFile(out, 'utf8');
  assert.equal(html.split(OPEN).length - 1, 1);
  const start = html.indexOf(OPEN) + OPEN.length;
  const block = html.slice(start, html.indexOf('</script>', start));
  assert.ok(!block.includes('<'), 'every < is escaped');
  assert.deepEqual(JSON.parse(block), events);
  assert.ok(html.indexOf(OPEN) < html.indexOf('</head>'), 'the events come before </head>');
});

test('the page needs no network: no http:// or https:// in a src or href', async () => {
  const dir = await scratch();
  await writeFile(join(dir, 'events.jsonl'), '{"ts":"t","seq":1,"kind":"night.start"}\n');
  await writeStaticView(join(dir, 'events.jsonl'), join(dir, 'view.html'));
  const html = await readFile(join(dir, 'view.html'), 'utf8');
  assert.doesNotMatch(html, /\b(?:src|href)\s*=\s*["']?\s*https?:\/\//i);
});

test('lines that are not events are left out; no events, or no file, writes nothing', async () => {
  const dir = await scratch();
  assert.deepEqual(parseEvents('{"kind":"a"}\nnot json\n{"n":1}\n[1]\n\n{"kind":"b"'), [{ kind: 'a' }]);
  await writeFile(join(dir, 'events.jsonl'), '{"n":1}\n');
  assert.equal(await writeStaticView(join(dir, 'events.jsonl'), join(dir, 'view.html')), 0);
  assert.equal(await writeStaticView(join(dir, 'missing.jsonl'), join(dir, 'view.html')), 0);
  await assert.rejects(readFile(join(dir, 'view.html')), /ENOENT/);
});

test('embedEvents keeps replacement patterns in event text as they are and needs a </head>', () => {
  const html = embedEvents('<head></head><body></body>', [{ kind: 'x', text: "$& $' $`" }]);
  assert.ok(html.includes("$& $' $`"));
  assert.throws(() => embedEvents('<body></body>', []), /no <\/head>/);
});
