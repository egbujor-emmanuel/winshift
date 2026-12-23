import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { INDEX_FILE } from '../../src/view/page.ts';
import { embedEvents } from '../../src/view/static.ts';
import { loadNight } from './helpers.ts';

const STATE_FILE = fileURLToPath(new URL('../../src/view/state.js', import.meta.url));
const html = readFileSync(INDEX_FILE, 'utf8');
const source = readFileSync(STATE_FILE, 'utf8');

test('the reducer pasted into the page equals src/view/state.js byte for byte', () => {
  const start = html.indexOf('<script type="module">\n') + '<script type="module">\n'.length;
  assert.ok(start > 0);
  assert.equal(html.slice(start, start + source.length), source);
  assert.equal(html.split(source).length - 1, 1);
});

test('the page has no innerHTML and no http:// or https:// in any src or href', () => {
  assert.doesNotMatch(html, /innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
  assert.doesNotMatch(html, /\b(?:src|href)\s*=\s*["']?\s*https?:\/\//i);
  assert.doesNotMatch(html, /<script[^>]*\bsrc=/i);
});

interface FakeNode {
  tag: string;
  textContent: string;
  children: FakeNode[];
  replaceChildren(...nodes: FakeNode[]): void;
}

function node(tag: string, textContent = ''): FakeNode {
  return { tag, textContent, children: [], replaceChildren(...nodes) { this.children = nodes; } };
}

/** Run the page's module script against a minimal DOM; `export` is dropped because a plain script cannot hold it. */
function runPage(page: string): { byId: Record<string, FakeNode>; sources: string[] } {
  const byId: Record<string, FakeNode> = Object.fromEntries(['night', 'station', 'status', 'totals', 'log'].map((id) => [id, node('x')]));
  const embedded = /<script type="application\/json" id="winshift-events">([^]*?)<\/script>/.exec(page);
  if (embedded) byId['winshift-events'] = node('script', embedded[1]);
  const sources: string[] = [];
  class EventSource { constructor(url: string) { sources.push(url); } }
  const script = /<script type="module">\n([^]*?)<\/script>/.exec(page)?.[1] ?? '';
  const document = { getElementById: (id: string) => byId[id] ?? null, createElement: (tag: string) => node(tag) };
  runInNewContext(script.replaceAll(/^export /gm, ''), { document, EventSource, structuredClone });
  return { byId, sources };
}

test('replay mode renders the night date, the totals and the newest 20 log lines from the embedded events', () => {
  const { byId, sources } = runPage(embedEvents(html, loadNight()));
  assert.deepEqual(sources, [], 'no EventSource in replay mode');
  assert.equal(byId.night?.textContent, 'Night 2026-12-22 (finished)');
  const totals = byId.totals?.children.map((child) => child.textContent) ?? [];
  assert.deepEqual(totals.slice(0, 4), ['Tests', '13621', 'Failed', '36']);
  assert.deepEqual(totals.filter((_, index) => index % 2 === 0), ['Tests', 'Failed', 'Windows-only', 'Clusters', 'Accepted', 'Needs a person', 'PRs']);
  assert.equal(byId.log?.children.length, 20);
  assert.match(byId.log?.children[0]?.textContent ?? '', /Night 2026-12-22 ended/);
});

test('live mode opens /events; markup in event text stays text', () => {
  const { byId, sources } = runPage(html);
  assert.deepEqual(sources, ['/events']);
  assert.equal(byId.log?.children.length, 0, 'nothing is drawn until an event arrives');
  const hostile = embedEvents(html, [{ ts: 't', seq: 1, kind: 'step.failed', repo: 'a/b', step: 's', error: '<img src=x onerror=alert(1)>' }]);
  const replay = runPage(hostile);
  assert.ok(replay.byId.log?.children[0]?.textContent.includes('<img src=x onerror=alert(1)>'));
  assert.equal(replay.byId.log?.children[0]?.tag, 'li');
});

test('a corrupt embedded block is reported, not thrown', () => {
  const { byId } = runPage(html.replace('</head>', '<script type="application/json" id="winshift-events">{nope</script></head>'));
  assert.equal(byId.status?.textContent, 'The embedded events could not be read.');
});
