import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { trimLineEnd, verifyClean } from '../../src/export/verify.ts';

test('trimLineEnd drops only the trailing CR and LF characters', () => {
  assert.equal(trimLineEnd('abc\r\n'), 'abc');
  assert.equal(trimLineEnd('abc\n\n\r'), 'abc');
  assert.equal(trimLineEnd('a\r\nb'), 'a\r\nb');
  assert.equal(trimLineEnd('\r\n'), '');
  assert.equal(trimLineEnd(''), '');
});

test('a 50,000-character near miss (many line breaks, then text) finishes within 100 ms', () => {
  const nearMiss = `${'\r\n'.repeat(25_000)}x`;
  const started = performance.now();
  assert.equal(trimLineEnd(nearMiss), nearMiss);
  assert.ok(performance.now() - started < 100);
});

test('verifyClean shows a leaking line redacted and without its line ending', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'winshift-verify-'));
  try {
    await writeFile(join(dir, 'a.txt'), 'fine\nSECRET path\r\n');
    const scanner = { leaks: (text: string) => text.includes('SECRET'), redact: (text: string) => text.replaceAll('SECRET', '<redacted>') };
    await assert.rejects(verifyClean(dir, ['a.txt'], scanner), (error: Error) => error.message === 'export is not clean, a.txt:2: <redacted> path');
    await verifyClean(dir, [], scanner);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
