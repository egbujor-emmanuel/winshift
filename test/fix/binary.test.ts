import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import { defaultBinaryPath, launchSpec, resolveTirionBinary } from '../../src/fix/binary.ts';

const dirs: string[] = [];
after(async () => {
  for (const dir of dirs) await rm(dir, { recursive: true, force: true });
});

async function tempFile(name: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'winshift-binary-'));
  dirs.push(dir);
  const path = join(dir, name);
  await writeFile(path, '');
  return path;
}

describe('resolveTirionBinary', () => {
  test('WINSHIFT_TIRION wins and must be an existing absolute file', async () => {
    const path = await tempFile('tirion.exe');
    assert.deepEqual(await resolveTirionBinary({ WINSHIFT_TIRION: path }, 'linux'), { ok: true, path });
  });

  test('a relative name is refused, never looked up on PATH', async () => {
    const result = await resolveTirionBinary({ WINSHIFT_TIRION: 'tirion' }, 'win32');
    assert.ok(!result.ok && /absolute/.test(result.detail));
  });

  test('a missing file and a directory are refused', async () => {
    const path = await tempFile('x');
    const missing = await resolveTirionBinary({ WINSHIFT_TIRION: `${path}.missing` }, 'linux');
    assert.ok(!missing.ok && /does not exist/.test(missing.detail));
    const dir = await resolveTirionBinary({ WINSHIFT_TIRION: join(path, '..') }, 'linux');
    assert.ok(!dir.ok && /not a file/.test(dir.detail));
  });

  test('on Windows the default is under LOCALAPPDATA; elsewhere there is none', async () => {
    assert.equal(defaultBinaryPath({ LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local' }, 'win32'), join('C:\\Users\\u\\AppData\\Local', 'Programs', 'tirion', 'tirion.exe'));
    assert.equal(defaultBinaryPath({}, 'win32'), undefined);
    assert.equal(defaultBinaryPath({ LOCALAPPDATA: 'x' }, 'linux'), undefined);
    const none = await resolveTirionBinary({}, 'linux');
    assert.ok(!none.ok && /WINSHIFT_TIRION/.test(none.detail));
  });
});

test('launchSpec runs scripts under this Node and real binaries as themselves', () => {
  assert.deepEqual(launchSpec('/x/fake.mjs'), { file: process.execPath, prefix: ['/x/fake.mjs'] });
  assert.deepEqual(launchSpec('/x/tirion.exe'), { file: '/x/tirion.exe', prefix: [] });
});
