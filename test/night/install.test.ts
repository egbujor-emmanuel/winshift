import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { describe, test } from 'node:test';
import { installCommand, installDependencies } from '../../src/night/install.ts';
import type { InstallRunner } from '../../src/night/install.ts';

const LOOKUP = { nodePath: 'N:\\node\\node.exe', exists: () => true };
const SECRETS = ['GITHUB_TOKEN', 'GH_TOKEN', 'GITHUB_PAT', 'SONAR_TOKEN'];

async function withRepo(body: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'winshift-install-'));
  try {
    await writeFile(join(dir, 'package-lock.json'), '{}');
    await body(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe('installCommand', () => {
  test('every manager skips install scripts by default', () => {
    for (const manager of ['npm', 'pnpm', 'yarn', 'bun'] as const) {
      const { args } = installCommand(manager, { ...LOOKUP, platform: 'linux', env: {}, home: 'H' });
      assert.ok(args.includes('--ignore-scripts'), `${manager}: ${args.join(' ')}`);
    }
  });

  test('installScripts: true is the explicit opt-in', () => {
    const { file, args } = installCommand('npm', { ...LOOKUP, installScripts: true });
    assert.equal(file, LOOKUP.nodePath);
    assert.ok(args[0]?.endsWith('npm-cli.js'));
    assert.deepEqual(args.slice(1), ['ci']);
  });

  test('a manager that is not in a fixed place is an error naming it', () => {
    assert.throws(() => installCommand('pnpm', { nodePath: LOOKUP.nodePath, exists: () => false }), /pnpm was not found/);
  });
});

describe('installCommand with Yarn 2+', () => {
  const REPO = join(tmpdir(), 'berry-repo');
  const YARN = { berry: true, yarnPath: '.yarn/releases/yarn-4.18.1.cjs' };

  test('runs the repo yarnPath under node with --immutable --mode=skip-build', () => {
    const { file, args } = installCommand('yarn', { ...LOOKUP, yarn: YARN, repoDir: REPO });
    assert.equal(file, LOOKUP.nodePath);
    assert.deepEqual(args, [join(REPO, '.yarn', 'releases', 'yarn-4.18.1.cjs'), 'install', '--immutable', '--mode=skip-build']);
  });

  test('uses process.execPath when no node path is given, and scripts opt-in drops skip-build', () => {
    const { file, args } = installCommand('yarn', { yarn: YARN, repoDir: REPO, installScripts: true });
    assert.equal(file, process.execPath);
    assert.deepEqual(args.slice(1), ['install', '--immutable']);
  });

  test('berry without a yarnPath uses the found yarn with the berry arguments', () => {
    const { args } = installCommand('yarn', { ...LOOKUP, yarn: { berry: true } });
    assert.ok(args[0]?.endsWith('yarn.js'));
    assert.deepEqual(args.slice(1), ['install', '--immutable', '--mode=skip-build']);
  });

  test('Yarn 1 is unchanged', () => {
    const { args } = installCommand('yarn', { ...LOOKUP, yarn: { berry: false } });
    assert.deepEqual(args.slice(1), ['install', '--frozen-lockfile', '--ignore-scripts']);
    assert.deepEqual(installCommand('yarn', LOOKUP).args.slice(1), ['install', '--frozen-lockfile', '--ignore-scripts']);
  });

  test('a yarnPath without its repository is an error; the option is ignored for other managers', () => {
    assert.throws(() => installCommand('yarn', { ...LOOKUP, yarn: YARN }), /relative to/);
    assert.deepEqual(installCommand('npm', { ...LOOKUP, yarn: YARN }).args.slice(1), ['ci', '--ignore-scripts']);
  });
});

describe('installDependencies', () => {
  test('a Yarn 4 repo installs through its own yarnPath, once, at the repository root', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'winshift-install-'));
    try {
      await writeFile(join(dir, 'yarn.lock'), '');
      await writeFile(join(dir, 'package.json'), JSON.stringify({ packageManager: 'yarn@4.18.1', workspaces: ['packages/*'] }));
      await writeFile(join(dir, '.yarnrc.yml'), 'yarnPath: .yarn/releases/yarn-4.18.1.cjs\nnodeLinker: node-modules\n');
      await mkdir(join(dir, '.yarn', 'releases'), { recursive: true });
      await writeFile(join(dir, '.yarn', 'releases', 'yarn-4.18.1.cjs'), '');
      const calls: { file: string; args: string[]; cwd: string }[] = [];
      const run: InstallRunner = async (file, args, cwd) => void calls.push({ file, args, cwd });
      const result = await installDependencies(dir, { ...LOOKUP, run });
      assert.deepEqual(result, { packageManager: 'yarn', lockfile: 'yarn.lock', installed: true, yarn: { berry: true, yarnPath: '.yarn/releases/yarn-4.18.1.cjs' } });
      assert.deepEqual(calls, [{ file: LOOKUP.nodePath, args: [join(dir, '.yarn', 'releases', 'yarn-4.18.1.cjs'), 'install', '--immutable', '--mode=skip-build'], cwd: dir }]);
      await writeFile(join(dir, '.yarnrc.yml'), 'yarnPath: ../x.cjs\n');
      await assert.rejects(installDependencies(dir, { ...LOOKUP, run }), /leaves the repository/);
      assert.equal(calls.length, 1, 'a refused yarnPath runs nothing');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('a Yarn 1 repo keeps --frozen-lockfile --ignore-scripts and records no yarn setup', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'winshift-install-'));
    try {
      await writeFile(join(dir, 'yarn.lock'), '');
      await writeFile(join(dir, 'package.json'), JSON.stringify({ packageManager: 'yarn@1.22.22' }));
      const calls: string[][] = [];
      const run: InstallRunner = async (_file, args) => void calls.push(args);
      const result = await installDependencies(dir, { ...LOOKUP, run });
      assert.deepEqual(result, { packageManager: 'yarn', lockfile: 'yarn.lock', installed: true });
      assert.deepEqual(calls[0]?.slice(1), ['install', '--frozen-lockfile', '--ignore-scripts']);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('runs with no GitHub or other secrets in its environment, and without scripts', async () => {
    const saved = { ...process.env };
    Object.assign(process.env, { GITHUB_TOKEN: 'a', GH_TOKEN: 'b', GITHUB_PAT: 'c', SONAR_TOKEN: 'd' });
    const calls: { args: string[]; env: NodeJS.ProcessEnv; cwd: string }[] = [];
    const run: InstallRunner = async (_file, args, cwd, env) => void calls.push({ args, env, cwd });
    try {
      await withRepo(async (dir) => {
        const result = await installDependencies(dir, { ...LOOKUP, run });
        assert.deepEqual(result, { packageManager: 'npm', lockfile: 'package-lock.json', installed: true });
        assert.equal(calls.length, 1);
        assert.equal(calls[0]?.cwd, dir);
        assert.ok(calls[0]?.args.includes('--ignore-scripts'));
        for (const name of SECRETS) assert.equal(calls[0]?.env[name], undefined, name);
        await installDependencies(dir, { ...LOOKUP, run, installScripts: true });
        assert.ok(!calls[1]?.args.includes('--ignore-scripts'));
      });
    } finally {
      for (const name of SECRETS) {
        if (saved[name] === undefined) delete process.env[name];
        else process.env[name] = saved[name];
      }
    }
  });

  test('no lockfile and no dependencies, no install', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'winshift-install-'));
    try {
      const run: InstallRunner = async () => assert.fail('must not run');
      assert.equal((await installDependencies(dir, { run })).installed, false);
      await writeFile(join(dir, 'package.json'), JSON.stringify({ name: 'x', dependencies: {}, devDependencies: {} }));
      assert.equal((await installDependencies(dir, { run })).installed, false);
      await writeFile(join(dir, 'package.json'), '{ nope');
      await assert.rejects(installDependencies(dir, { run }), /not valid JSON/);
      await writeFile(join(dir, 'package.json'), '[]');
      await assert.rejects(installDependencies(dir, { run }), /JSON object/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('no lockfile with devDependencies: npm install --no-package-lock, resolved.json and an install.unlocked event', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'winshift-install-'));
    try {
      await writeFile(join(dir, 'package.json'), JSON.stringify({ name: 'trash-cli', devDependencies: { ava: '^6.0.0' } }));
      const calls: { args: string[]; env: NodeJS.ProcessEnv; cwd: string }[] = [];
      const run: InstallRunner = async (_file, args, cwd, env) => void calls.push({ args, env, cwd });
      const listed: string[][] = [];
      const profilePath = join(homedir(), 'some-patient');
      const list = async (_file: string, args: string[]): Promise<string> => (listed.push(args), JSON.stringify({ name: 'trash-cli', path: profilePath, dependencies: { ava: { version: '6.4.1' } } }));
      const events: { kind: string; data?: Record<string, unknown> }[] = [];
      const log = { event: (kind: string, data?: Record<string, unknown>) => void events.push({ kind, data }) };
      const resolvedDir = join(dir, 'out', 'install');
      const result = await installDependencies(dir, { ...LOOKUP, run, list, log, resolvedDir, upstream: 'sindresorhus/trash-cli' });
      assert.deepEqual(result, { packageManager: 'npm', lockfile: undefined, installed: true });
      assert.deepEqual(calls[0]?.args.slice(1), ['install', '--no-package-lock', '--ignore-scripts', '--no-audit', '--no-fund']);
      assert.equal(calls[0]?.cwd, dir);
      assert.equal(calls[0]?.env.GITHUB_TOKEN, undefined);
      assert.deepEqual(listed[0]?.slice(1), ['ls', '--json', '--depth=0']);
      const resolved = await readFile(join(resolvedDir, 'resolved.json'), 'utf8');
      assert.equal(JSON.parse(resolved).dependencies.ava.version, '6.4.1');
      assert.equal(JSON.parse(resolved).path, '<HOME>/some-patient'.replace('/', sep));
      assert.ok(!resolved.includes(profilePath.replaceAll('\\', '\\\\')), 'the raw profile path is gone');
      assert.equal(events[0]?.kind, 'install.unlocked');
      assert.equal(events[0]?.data?.repo, 'sindresorhus/trash-cli');
      assert.match(String(events[0]?.data?.reason), /no package-lock\.json/);
      await installDependencies(dir, { ...LOOKUP, run, list: async () => 'not json', resolvedDir, installScripts: true });
      assert.ok(!calls[1]?.args.includes('--ignore-scripts'));
      assert.match(await readFile(join(resolvedDir, 'resolved.json'), 'utf8'), /did not print JSON/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('with a lockfile, npm ci is unchanged and nothing is listed', async () => {
    await withRepo(async (dir) => {
      await writeFile(join(dir, 'package.json'), JSON.stringify({ devDependencies: { ava: '1' } }));
      const calls: string[][] = [];
      await installDependencies(dir, { ...LOOKUP, run: async (_file, args) => void calls.push(args), list: async () => assert.fail('no listing') });
      assert.deepEqual(calls[0]?.slice(1), ['ci', '--ignore-scripts']);
    });
  });
});
