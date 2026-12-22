import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import { linkNodeModules } from '../../src/night/worktree-deps.ts';
import { git } from '../../src/witness/git.ts';
import { commitFile, makeRepos } from '../witness/repo.ts';

const cleanups: (() => Promise<void>)[] = [];

after(async () => {
  for (const cleanup of cleanups) await cleanup();
});

describe('linkNodeModules', () => {
  test('links the root node_modules, and a monorepo package node_modules, once each, and keeps them out of commits', async () => {
    const repos = await makeRepos();
    cleanups.push(repos.cleanup);
    await commitFile(repos.patient, 'packages/a/package.json', '{}\n');
    const work = await mkdtemp(join(tmpdir(), 'winshift-wt-'));
    cleanups.push(() => rm(work, { recursive: true, force: true }));
    const worktree = join(work, 'wt');
    await git(['worktree', 'add', '-q', '--detach', worktree, 'HEAD'], { cwd: repos.patient });

    assert.equal(await linkNodeModules(repos.patient, worktree), 'none');
    await mkdir(join(repos.patient, 'node_modules'));
    await mkdir(join(repos.patient, 'packages', 'a', 'node_modules'));
    assert.equal(await linkNodeModules(repos.patient, worktree), 'linked');
    assert.equal(await linkNodeModules(repos.patient, worktree), 'present');
    assert.equal(await linkNodeModules(repos.patient, worktree, 'packages/a'), 'linked');
    assert.equal(await linkNodeModules(repos.patient, worktree, 'packages/a'), 'present');
    assert.ok(existsSync(join(worktree, 'node_modules')));
    assert.ok(existsSync(join(worktree, 'packages', 'a', 'node_modules')));
    assert.equal(await git(['status', '--porcelain'], { cwd: worktree }), '', 'the links stay out of the fix commit');
    const exclude = await readFile(await git(['rev-parse', '--path-format=absolute', '--git-path', 'info/exclude'], { cwd: repos.patient }), 'utf8');
    assert.deepEqual(exclude.split(/\r?\n/).filter((line) => line.endsWith('node_modules')), ['/node_modules', '/packages/a/node_modules']);
    await assert.rejects(linkNodeModules(repos.patient, worktree, '../x'), /packageDir/);
  });
});
