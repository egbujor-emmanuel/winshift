import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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

describe('installDependencies', () => {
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

  test('no lockfile, no install', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'winshift-install-'));
    try {
      const run: InstallRunner = async () => assert.fail('must not run');
      assert.equal((await installDependencies(dir, { run })).installed, false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
