import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { INDEX_FILE } from '../../src/view/page.ts';
import { githubUrl, runUrl } from '../../web/src/lib/links.ts';

const MAX_BYTES = 2.5 * 1024 * 1024;
const WEB_SRC = fileURLToPath(new URL('../../web/src/', import.meta.url));

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? sourceFiles(join(dir, entry.name)) : [join(dir, entry.name)]));
}

test('the built page exists and stays under 2.5 MB', () => {
  assert.ok(statSync(INDEX_FILE).isFile());
  assert.ok(statSync(INDEX_FILE).size < MAX_BYTES, `${statSync(INDEX_FILE).size} bytes`);
});

test('the built page handles an embedded night and follows a live one', () => {
  const html = readFileSync(INDEX_FILE, 'utf8');
  assert.ok(html.includes('winshift-events'));
  assert.match(html, /EventSource\(\s*["'`]\/events["'`]\s*\)/);
});

test('the built page carries no three.js deprecation text', () => {
  assert.doesNotMatch(readFileSync(INDEX_FILE, 'utf8'), /This module has been deprecated/);
});

test('the built page loads nothing from the network: no http:// or https:// in any src or href', () => {
  const markup = readFileSync(INDEX_FILE, 'utf8').replaceAll(/<script\b[^>]*>[^]*?<\/script>/gi, '<script></script>').replaceAll(/<style\b[^>]*>[^]*?<\/style>/gi, '<style></style>');
  assert.doesNotMatch(markup, /\b(?:src|href)\s*=\s*["']?\s*(?:https?:)?\/\//i);
  assert.doesNotMatch(markup, /<script[^>]*\bsrc=/i);
  const linked = [...markup.matchAll(/<link\b[^>]*\bhref\s*=\s*["']([^"']*)/gi)].map((found) => found[1] ?? '');
  for (const href of linked) assert.ok(href.startsWith('data:'), `a <link> loads ${href.slice(0, 40)}: only inline data: icons are allowed`);
});

test('the page has its own icon, inline, and a description and share card', () => {
  const markup = readFileSync(INDEX_FILE, 'utf8');
  assert.match(markup, /<link rel="icon" type="image\/svg\+xml" href="data:image\/svg\+xml,/);
  assert.match(markup, /<meta name="description" content="[^"]+">/);
  assert.match(markup, /<meta property="og:title" content="[^"]+">/);
});

test('the scene wrapper clips its contents so hidden labels cannot widen the page', () => {
  const scene = readFileSync(join(WEB_SRC, 'night', 'NightScene.tsx'), 'utf8');
  const classes = /SCENE_CLASS\s*=\s*'([^']*)'/.exec(scene)?.[1]?.split(/\s+/) ?? [];
  for (const name of ['overflow-hidden', 'overflow-clip', '[contain:paint]']) assert.ok(classes.includes(name), `scene wrapper lacks ${name}`);
  assert.match(scene, /<section\b[^>]*className=\{SCENE_CLASS\}/);
  const built = readFileSync(INDEX_FILE, 'utf8');
  assert.match(built, /overflow:\s*clip/);
  assert.match(built, /contain:\s*paint/);
  assert.match(readFileSync(join(WEB_SRC, 'night', 'Projector.tsx'), 'utf8'), /style\.display\s*=\s*shown\s*\?\s*''\s*:\s*'none'/);
});

test('the cluster table never scrolls sideways: on a phone each row stacks into a card, so nothing can widen the page', () => {
  const chart = readFileSync(join(WEB_SRC, 'patients', 'PatientChart.tsx'), 'utf8');
  assert.doesNotMatch(chart, /overflow-x-auto|min-w-\[\d/, 'no horizontal scroller and no minimum table width');
  assert.match(chart, /<thead className="max-\[699px\]:sr-only">/);
  const row = readFileSync(join(WEB_SRC, 'patients', 'ClusterRow.tsx'), 'utf8');
  for (const label of ['Evidence', 'Tests', 'Tirion', 'Inspector', 'Outcome']) assert.match(row, new RegExp(`data-label="${label}"`));
  assert.match(row, /before:content-\[attr\(data-label\)\]/);
});

test('on a phone the crew draws no hand-off curves, so no line crosses an agent name', () => {
  const lanes = readFileSync(join(WEB_SRC, 'crew', 'CrewLanes.tsx'), 'utf8');
  assert.match(lanes, /width > 0 && !narrow && \(\s*<div[^>]*>\s*<Connectors\b/);
});

test('no component sets inner HTML from event text', () => {
  const files = sourceFiles(WEB_SRC);
  assert.ok(files.length > 0, 'web/src has source files');
  for (const file of files) assert.doesNotMatch(readFileSync(file, 'utf8'), /dangerouslySetInnerHTML/, file);
});

test('no file under web/src assigns innerHTML or writes markup', () => {
  for (const file of sourceFiles(WEB_SRC)) {
    const text = readFileSync(file, 'utf8');
    assert.doesNotMatch(text, /\b(?:innerHTML|outerHTML)\s*\+?=(?!=)/, file);
    assert.doesNotMatch(text, /insertAdjacentHTML|document\.write\b/, file);
  }
});

test('every external link in web/src is built only from githubUrl or runUrl', () => {
  let links = 0;
  for (const file of sourceFiles(WEB_SRC).filter((name) => /\.tsx$/.test(name))) {
    const text = readFileSync(file, 'utf8');
    assert.doesNotMatch(text, /\bhref\s*=\s*(?:"|'|\{\s*[`"'])/, `${file}: a literal href`);
    for (const match of text.matchAll(/\bhref=\{\s*([\w.]+)\s*\}/g)) {
      links += 1;
      const name = (match[1] ?? '').replaceAll('.', '\\.');
      assert.match(text, new RegExp(`\\b${name}\\s*=[^;\\n]*\\b(?:githubUrl|runUrl)\\(`), `${file}: href ${match[1]} is not from githubUrl or runUrl`);
    }
  }
  assert.ok(links > 0, 'the board has external links');
  assert.doesNotMatch(readFileSync(join(WEB_SRC, 'lib', 'links.ts'), 'utf8').replace(/^const GITHUB = 'https:\/\/github\.com\/';$/m, ''), /https?:\/\//);
});

test('the link helpers accept only https://github.com/ URLs', () => {
  assert.equal(githubUrl('https://github.com/a/b/pull/1'), 'https://github.com/a/b/pull/1');
  for (const bad of ['http://github.com/a', 'https://evil.example/https://github.com/', 'javascript:alert(1)', '//github.com/a', 'https://github.com.evil.example/', undefined, null, 7]) assert.equal(githubUrl(bad), undefined, String(bad));
  assert.equal(runUrl('a/b', 5), 'https://github.com/a/b/actions/runs/5');
  for (const fork of [undefined, 'a', 'a/b/c', '../x/y', 'a/b?x=1']) assert.equal(runUrl(fork, 5), undefined, String(fork));
  assert.equal(runUrl('a/b', null), undefined);
});
