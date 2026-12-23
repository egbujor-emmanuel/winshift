/** Files a test run leaves in the clone stay out of the fix commit (temp git repos, no network). */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, describe, test } from 'node:test';
import { commitWorktree } from '../../src/fix/worktree.ts';
import type { EventData } from '../../src/log/events.ts';
import { byproductPaths, excludeByproducts } from '../../src/night/byproducts.ts';
import { ensureExcluded, excludeEntry, excludeFile, excludedPaths, literalOf } from '../../src/night/info-exclude.ts';
import { git } from '../../src/witness/git.ts';
import { makeRepos } from '../witness/repo.ts';

const cleanups: (() => Promise<void>)[] = [];

after(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup();
});

async function put(dir: string, name: string, text = 'x\n'): Promise<void> {
  await mkdir(dirname(join(dir, name)), { recursive: true });
  await writeFile(join(dir, name), text);
}

function recorder(): { log: { event: (kind: string, data?: EventData) => never }; events: Array<{ kind: string; data?: EventData }> } {
  const events: Array<{ kind: string; data?: EventData }> = [];
  return { events, log: { event: (kind, data) => { events.push({ kind, ...(data === undefined ? {} : { data }) }); return undefined as never; } } };
}

describe('info/exclude entries', () => {
  test('are anchored and escaped, and read back to the same path', () => {
    assert.equal(excludeEntry('_fixture_dot/.hidden'), '/_fixture_dot/.hidden');
    assert.equal(excludeEntry('a b/[x].txt'), '/a b/\\[x].txt');
    assert.equal(excludeEntry('w*?\\v'), '/w\\*\\?\\\\v');
    assert.equal(excludeEntry('#note'), '/\\#note');
    assert.equal(excludeEntry('!bang'), '/\\!bang');
    assert.equal(excludeEntry('end  '), '/end\\ \\ ');
    for (const path of ['a b/[x].txt', 'w*?\\v', '#note', '!bang', 'end  ', 'plain/file.js']) assert.equal(literalOf(excludeEntry(path)), path);
  });

  test('escape only the trailing spaces, and a long run of spaces is answered at once', () => {
    const spaces = ' '.repeat(50_000);
    const started = Date.now();
    assert.equal(excludeEntry(`${spaces}x`), `/${spaces}x`);
    assert.equal(excludeEntry(`x${spaces}`), `/x${'\\ '.repeat(50_000)}`);
    assert.equal(excludeEntry('tab\t '), '/tab\t\\ ');
    assert.ok(Date.now() - started < 2000, 'no super-linear backtracking');
  });

  test('literalOf skips comments, wildcards, directories and unanchored lines', () => {
    for (const line of ['', '# comment', 'node_modules', '/dir/', '/a*b', '/a?b', '/a[b]', '/', '/trailing\\']) assert.equal(literalOf(line), undefined, JSON.stringify(line));
  });
});

describe('excludeByproducts', () => {
  test('excludes what the baseline run left, escapes it, adds nothing twice and keeps worktrees clean', async () => {
    const repos = await makeRepos();
    cleanups.push(repos.cleanup);
    await put(repos.patient, '_fixture_dot/.hidden');
    await put(repos.patient, 'a b/[x].txt');
    const { log, events } = recorder();

    assert.equal(await excludeByproducts(repos.patient, log, 'o/r'), 2);
    assert.deepEqual(events, [{ kind: 'intake.byproducts_excluded', data: { repo: 'o/r', count: 2 } }]);
    const lines = (await readFile(await excludeFile(repos.patient), 'utf8')).split(/\r?\n/);
    assert.ok(lines.includes('/_fixture_dot/.hidden'));
    assert.ok(lines.includes('/a b/\\[x].txt'));
    assert.equal(await git(['status', '--porcelain'], { cwd: repos.patient }), '', 'the clone no longer lists them');
    assert.equal(await excludeByproducts(repos.patient, log, 'o/r'), 0);
    assert.equal(events.length, 1, 'nothing logged when nothing was found');
    const after = (await readFile(await excludeFile(repos.patient), 'utf8')).split(/\r?\n/);
    assert.deepEqual(after, lines, 'no duplicate lines');

    const work = await mkdtemp(join(tmpdir(), 'winshift-wt-'));
    cleanups.push(() => rm(work, { recursive: true, force: true }));
    const worktree = join(work, 'wt');
    await git(['worktree', 'add', '-q', '--detach', worktree, 'HEAD'], { cwd: repos.patient });
    await put(worktree, '_fixture_dot/.hidden');
    await put(worktree, 'a b/[x].txt');
    assert.equal(await git(['status', '--porcelain'], { cwd: worktree }), '', 'a worktree of the clone skips them too');
    assert.deepEqual([...(await byproductPaths(repos.patient))].sort(), ['_fixture_dot/.hidden', 'a b/[x].txt']);
  });

  test('leaves dependency links, ignored files and tracked files alone', async () => {
    const repos = await makeRepos();
    cleanups.push(repos.cleanup);
    await put(repos.patient, '.gitignore', 'ignored.log\n');
    await git(['add', '.gitignore'], { cwd: repos.patient });
    await git(['-c', 'commit.gpgsign=false', '-c', 'user.name=t', '-c', 'user.email=t@example.test', 'commit', '-q', '-m', 'ignore'], { cwd: repos.patient });
    await put(repos.patient, 'ignored.log');
    await put(repos.patient, 'node_modules/pkg/index.js');
    await put(repos.patient, 'packages/a/node_modules/pkg/index.js');
    await put(repos.patient, 'other/node_modules/x.js');
    await ensureExcluded(repos.patient, '/node_modules');
    await ensureExcluded(repos.patient, '/packages/a/node_modules');
    await put(repos.patient, 'left.txt');
    const { log, events } = recorder();

    assert.equal(await excludeByproducts(repos.patient, log, 'o/r'), 1);
    assert.deepEqual(events[0]?.data, { repo: 'o/r', count: 1 });
    assert.deepEqual([...(await byproductPaths(repos.patient))], ['left.txt']);
    assert.deepEqual(await excludedPaths(repos.patient), ['node_modules', 'packages/a/node_modules', 'left.txt']);
  });

  test('a clone with nothing left behind logs nothing', async () => {
    const repos = await makeRepos();
    cleanups.push(repos.cleanup);
    const { log, events } = recorder();
    assert.equal(await excludeByproducts(repos.patient, log, 'o/r'), 0);
    assert.deepEqual(events, []);
  });
});

describe('commitWorktree after the byproducts are excluded', () => {
  test('commits the fix file and not the byproduct', async () => {
    const repos = await makeRepos();
    cleanups.push(repos.cleanup);
    await put(repos.patient, '_fixture_nodot/visible');
    await excludeByproducts(repos.patient, recorder().log, 'o/r');
    const work = await mkdtemp(join(tmpdir(), 'winshift-wt-'));
    cleanups.push(() => rm(work, { recursive: true, force: true }));
    const worktree = join(work, 'wt');
    await git(['worktree', 'add', '-q', '--detach', worktree, 'HEAD'], { cwd: repos.patient });
    await put(worktree, '_fixture_nodot/visible');
    await put(worktree, 'cli.js', 'fixed\n');

    const result = await commitWorktree(worktree, 'fix: the real fix');
    assert.equal(result.ok && result.committed, true);
    const files = await git(['show', '--name-only', '--format=', 'HEAD'], { cwd: worktree });
    assert.equal(files, 'cli.js');
  });
});
