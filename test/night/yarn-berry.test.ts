import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import { detectYarn, resolveYarnPath } from '../../src/night/yarn-berry.ts';

const dirs: string[] = [];

after(async () => {
  for (const dir of dirs) await rm(dir, { recursive: true, force: true });
});

async function repo(rc: string | undefined, release = '.yarn/releases/yarn-4.18.1.cjs'): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'winshift-berry-'));
  dirs.push(dir);
  await writeFile(join(dir, 'package.json'), JSON.stringify({ packageManager: 'yarn@4.18.1' }));
  if (rc !== undefined) await writeFile(join(dir, '.yarnrc.yml'), rc);
  await mkdir(join(dir, release, '..'), { recursive: true });
  await writeFile(join(dir, release), '// yarn');
  return dir;
}

describe('resolveYarnPath', () => {
  test('resolves relative to the repository root and checks the file', async () => {
    const dir = await repo(undefined);
    assert.equal(await resolveYarnPath(dir, '.yarn/releases/yarn-4.18.1.cjs'), join(dir, '.yarn', 'releases', 'yarn-4.18.1.cjs'));
  });

  test('refuses a path that leaves the repository', async () => {
    const dir = await repo(undefined);
    await assert.rejects(resolveYarnPath(dir, '../outside.cjs'), /leaves the repository/);
    await assert.rejects(resolveYarnPath(dir, join(tmpdir(), 'yarn.cjs')), /leaves the repository/);
  });

  test('refuses a missing file, a directory and a wrong extension', async () => {
    const dir = await repo(undefined);
    await assert.rejects(resolveYarnPath(dir, '.yarn/releases/none.cjs'), /not an existing file/);
    await mkdir(join(dir, 'dir.cjs'));
    await assert.rejects(resolveYarnPath(dir, 'dir.cjs'), /not an existing file/);
    await writeFile(join(dir, 'yarn.sh'), '');
    await assert.rejects(resolveYarnPath(dir, 'yarn.sh'), /\.cjs or \.js/);
  });

  test('refuses a link that points out of the repository', async (t) => {
    const dir = await repo(undefined);
    const outside = await repo(undefined);
    try {
      await symlink(join(outside, '.yarn', 'releases', 'yarn-4.18.1.cjs'), join(dir, 'link.cjs'), 'file');
    } catch {
      t.skip('this account cannot create symlinks');
      return;
    }
    await assert.rejects(resolveYarnPath(dir, 'link.cjs'), /through a link/);
  });
});

describe('detectYarn', () => {
  test('a yarnPath makes it berry and is returned relative with forward slashes', async () => {
    const dir = await repo('yarnPath: .yarn/releases/yarn-4.18.1.cjs\nnodeLinker: node-modules\n');
    assert.deepEqual(await detectYarn(dir), { berry: true, yarnPath: '.yarn/releases/yarn-4.18.1.cjs' });
  });

  test('packageManager yarn@4 alone is berry without a yarnPath; no signal is not berry', async () => {
    assert.deepEqual(await detectYarn(await repo(undefined)), { berry: true });
    const dir = await mkdtemp(join(tmpdir(), 'winshift-berry-'));
    dirs.push(dir);
    assert.deepEqual(await detectYarn(dir), { berry: false });
  });

  test('a yarnPath that escapes the repository is refused', async () => {
    const dir = await repo('yarnPath: ../../evil.cjs\n');
    await assert.rejects(detectYarn(dir), /leaves the repository/);
  });
});
