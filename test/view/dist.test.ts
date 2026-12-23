import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { INDEX_FILE } from '../../src/view/page.ts';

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

test('the built page loads nothing from the network: no http:// or https:// in any src or href', () => {
  const markup = readFileSync(INDEX_FILE, 'utf8').replaceAll(/<script\b[^>]*>[^]*?<\/script>/gi, '<script></script>').replaceAll(/<style\b[^>]*>[^]*?<\/style>/gi, '<style></style>');
  assert.doesNotMatch(markup, /\b(?:src|href)\s*=\s*["']?\s*(?:https?:)?\/\//i);
  assert.doesNotMatch(markup, /<script[^>]*\bsrc=/i);
  assert.doesNotMatch(markup, /<link[^>]*\bhref=/i);
});

test('no component sets inner HTML from event text', () => {
  const files = sourceFiles(WEB_SRC);
  assert.ok(files.length > 0, 'web/src has source files');
  for (const file of files) assert.doesNotMatch(readFileSync(file, 'utf8'), /dangerouslySetInnerHTML/, file);
});
