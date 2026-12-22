import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { cloneOrUpdate, installDependencies } from '../../src/night/install.ts';
import type { InstallRunner } from '../../src/night/install.ts';
import { GIT_POLICY, INSTALL_POLICY, removeInside, withNetRetry } from '../../src/night/net-retry.ts';
import type { NetRetry } from '../../src/night/net-retry.ts';

const SHA = 'a'.repeat(40);

interface Harness {
  net: NetRetry;
  events: { kind: string; data?: Record<string, unknown> }[];
  waits: number[];
  patientsDir: string;
}

async function withHarness(body: (h: Harness) => Promise<void>, stopAt = Number.MAX_SAFE_INTEGER): Promise<void> {
  const patientsDir = await mkdtemp(join(tmpdir(), 'winshift-net-'));
  const events: Harness['events'] = [];
  const waits: number[] = [];
  let now = 0;
  const clock = { now: () => now, sleep: async (ms: number) => void (waits.push(ms / 1000), (now += ms)) };
  try {
    await body({ net: { clock, stopAt, log: { event: (kind, data) => void events.push({ kind, data }) }, patientsDir }, events, waits, patientsDir });
  } finally {
    await rm(patientsDir, { recursive: true, force: true });
  }
}

function fakeGit(failures: string[], repoDir: string, seen: string[], partial: boolean[]) {
  return async (args: readonly string[]): Promise<string> => {
    seen.push(args[0] ?? '');
    if (args[0] === 'clone') {
      const failure = failures.shift();
      if (failure !== undefined) {
        await mkdir(repoDir, { recursive: true });
        await writeFile(join(repoDir, 'partial'), 'x');
        throw new Error(`git clone failed: ${failure}`);
      }
      partial.push(existsSync(join(repoDir, 'partial')));
      return '';
    }
    return args[0] === 'rev-parse' ? SHA : '';
  };
}

describe('clone retry', () => {
  test('a clone that is reset twice is retried after 30 and 60 s, removing the partial directory each time', async () => {
    await withHarness(async ({ net, events, waits, patientsDir }) => {
      const repoDir = join(patientsDir, 'repo');
      const seen: string[] = [];
      const present: boolean[] = [];
      const run = fakeGit(['error: RPC failed; curl 56 Recv failure: Connection was reset', 'fatal: Empty reply from server'], repoDir, seen, present);
      const sha = await cloneOrUpdate({ upstream: 'o/repo', repoDir, cloneUrl: 'https://example.invalid/o/repo.git', net, git: run });
      assert.equal(sha, SHA);
      assert.deepEqual(waits, [30, 60]);
      assert.deepEqual(present, [false], 'the partial directory was gone before the third try');
      const retries = events.filter((event) => event.kind === 'net.retry');
      assert.equal(retries.length, 2);
      assert.deepEqual(retries.map((event) => event.data?.attempt), [1, 2]);
      assert.equal(retries[0]?.data?.repo, 'o/repo');
      assert.equal(retries[0]?.data?.command, 'clone');
      assert.match(String(retries[0]?.data?.stderr), /RPC failed/);
    });
  });

  test('a clone error that is not transient fails at once with no retry', async () => {
    await withHarness(async ({ net, events, waits, patientsDir }) => {
      const repoDir = join(patientsDir, 'repo');
      const run = fakeGit(['remote: Repository not found.'], repoDir, [], []);
      await assert.rejects(cloneOrUpdate({ upstream: 'o/repo', repoDir, cloneUrl: 'u', net, git: run }), /Repository not found/);
      assert.deepEqual(waits, []);
      assert.equal(events.length, 0);
    });
  });

  test('an update fetches again on a transient error', async () => {
    await withHarness(async ({ net, waits, patientsDir }) => {
      const repoDir = join(patientsDir, 'repo');
      await mkdir(join(repoDir, '.git'), { recursive: true });
      let fetches = 0;
      const run = async (args: readonly string[]): Promise<string> => {
        if (args[0] === 'fetch' && fetches++ === 0) throw new Error('git fetch failed: fatal: unable to access: The requested URL returned error: 503');
        return args[0] === 'rev-parse' ? SHA : '';
      };
      await cloneOrUpdate({ upstream: 'o/repo', repoDir, cloneUrl: 'u', net, git: run });
      assert.equal(fetches, 2);
      assert.deepEqual(waits, [30]);
    });
  });

  test('clone and fetch get the 30 minute timeout, other git calls keep their default', async () => {
    await withHarness(async ({ net, patientsDir }) => {
      const calls: { command: string; timeoutMs: number | undefined }[] = [];
      const run = async (args: readonly string[], options: { timeoutMs?: number }): Promise<string> => {
        calls.push({ command: args[0] ?? '', timeoutMs: options.timeoutMs });
        return args[0] === 'rev-parse' ? SHA : '';
      };
      await cloneOrUpdate({ upstream: 'o/repo', repoDir: join(patientsDir, 'fresh'), cloneUrl: 'u', sha: SHA, net, git: run });
      await mkdir(join(patientsDir, 'old', '.git'), { recursive: true });
      await cloneOrUpdate({ upstream: 'o/repo', repoDir: join(patientsDir, 'old'), cloneUrl: 'u', net, git: run });
      const timeouts = (command: string) => calls.filter((call) => call.command === command).map((call) => call.timeoutMs);
      assert.deepEqual(timeouts('clone'), [30 * 60_000]);
      assert.deepEqual(timeouts('fetch'), [30 * 60_000]);
      assert.deepEqual(timeouts('checkout'), [undefined, undefined]);
    });
  });

  test('a timeout kill is transient', () => {
    assert.ok(GIT_POLICY.transient('git clone failed: timed out after 300 s'));
  });

  test('a .git without a HEAD is removed inside the patients folder, logged, and cloned again', async () => {
    await withHarness(async ({ net, events, patientsDir }) => {
      const repoDir = join(patientsDir, 'repo');
      await mkdir(join(repoDir, '.git'), { recursive: true });
      await writeFile(join(repoDir, 'stale'), 'x');
      const seen: string[] = [];
      let staleAtClone = true;
      const run = async (args: readonly string[]): Promise<string> => {
        seen.push(args.join(' '));
        if (args[0] === 'rev-parse' && args.includes('--verify')) throw new Error('git rev-parse failed: unknown revision');
        if (args[0] === 'clone') staleAtClone = existsSync(join(repoDir, 'stale'));
        return args[0] === 'rev-parse' ? SHA : '';
      };
      assert.equal(await cloneOrUpdate({ upstream: 'o/repo', repoDir, cloneUrl: 'u', net, git: run }), SHA);
      assert.equal(staleAtClone, false);
      assert.ok(seen.some((line) => line.startsWith('clone ')));
      assert.ok(!seen.some((line) => line.startsWith('fetch ')));
      assert.deepEqual(events.filter((event) => event.kind === 'prepare.partial_clone_removed').map((event) => event.data), [{ repo: 'o/repo' }]);
    });
  });

  test('a clone with a HEAD is fetched and nothing is removed', async () => {
    await withHarness(async ({ net, events, patientsDir }) => {
      const repoDir = join(patientsDir, 'repo');
      await mkdir(join(repoDir, '.git'), { recursive: true });
      await writeFile(join(repoDir, 'keep'), 'x');
      const seen: string[] = [];
      const run = async (args: readonly string[]): Promise<string> => {
        seen.push(args[0] ?? '');
        return args[0] === 'rev-parse' ? SHA : '';
      };
      await cloneOrUpdate({ upstream: 'o/repo', repoDir, cloneUrl: 'u', net, git: run });
      assert.ok(seen.includes('fetch'));
      assert.ok(!seen.includes('clone'));
      assert.ok(existsSync(join(repoDir, 'keep')));
      assert.equal(events.length, 0);
    });
  });

  test('without net a partial clone is an error and nothing is deleted', async () => {
    await withHarness(async ({ patientsDir }) => {
      const repoDir = join(patientsDir, 'repo');
      await mkdir(join(repoDir, '.git'), { recursive: true });
      const run = async (args: readonly string[]): Promise<string> => {
        if (args.includes('--verify')) throw new Error('no HEAD');
        return '';
      };
      await assert.rejects(cloneOrUpdate({ upstream: 'o/repo', repoDir, cloneUrl: 'u', git: run }), /partial clone/);
      assert.ok(existsSync(join(repoDir, '.git')));
    });
  });

  test('gives up after four retries, and never waits past the stop time', async () => {
    await withHarness(async ({ net, waits }) => {
      await assert.rejects(withNetRetry(net, GIT_POLICY, { repo: 'o/r', command: 'ls-remote' }, async () => Promise.reject(new Error('Could not resolve host'))), /resolve host/);
      assert.deepEqual(waits, [30, 60, 120, 240]);
    });
    await withHarness(async ({ net, waits }) => {
      await assert.rejects(withNetRetry(net, GIT_POLICY, { repo: 'o/r', command: 'fetch' }, async () => Promise.reject(new Error('early EOF'))), /early EOF/);
      assert.deepEqual(waits, [30], 'the 60 s wait would end after the stop time');
    }, 80_000);
  });

  test('without a net setup a failure is thrown at once', async () => {
    await assert.rejects(withNetRetry(undefined, GIT_POLICY, { repo: 'o/r', command: 'clone' }, async () => Promise.reject(new Error('early EOF'))), /early EOF/);
    assert.equal(await withNetRetry(undefined, GIT_POLICY, { repo: 'o/r', command: 'clone' }, async () => 7), 7);
  });

  test('every transient text of the task is recognised, and a plain error is not', () => {
    for (const text of ['RPC failed', 'Connection was reset', 'Connection reset by peer', 'Empty reply from server', 'Could not resolve host: x', 'Failed to connect to x', 'Connection timed out', 'Operation timed out', 'early EOF', 'unexpected disconnect while reading sideband packet', 'the remote end hung up unexpectedly', 'SSL_read: error', 'gnutls_handshake() failed', 'HTTP 502', 'The requested URL returned error: 503']) {
      assert.ok(GIT_POLICY.transient(text), text);
    }
    assert.ok(!GIT_POLICY.transient('Repository not found'));
    assert.ok(!GIT_POLICY.transient('The requested URL returned error: 404'));
  });
});

describe('removeInside', () => {
  test('removes a directory inside the parent, never the parent or a path outside it', async () => {
    await withHarness(async ({ patientsDir }) => {
      const inside = join(patientsDir, 'repo');
      await mkdir(inside);
      await removeInside(patientsDir, patientsDir);
      assert.ok(existsSync(patientsDir));
      await removeInside(join(patientsDir, 'other'), inside);
      assert.ok(existsSync(inside), 'outside the parent: kept');
      await removeInside(patientsDir, inside);
      assert.ok(!existsSync(inside));
    });
  });
});

describe('install retry', () => {
  async function withRepo(body: (dir: string) => Promise<void>): Promise<void> {
    const dir = await mkdtemp(join(tmpdir(), 'winshift-net-install-'));
    try {
      await writeFile(join(dir, 'package-lock.json'), '{}');
      await body(dir);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
  const LOOKUP = { nodePath: 'N:\\node\\node.exe', exists: () => true };

  test('an install that fails with ECONNRESET runs once more after 60 s', async () => {
    await withHarness(async ({ net, events, waits }) => {
      await withRepo(async (dir) => {
        let calls = 0;
        const run: InstallRunner = async () => {
          if (calls++ === 0) throw new Error('ci failed: npm ERR! code ECONNRESET');
        };
        const result = await installDependencies(dir, { ...LOOKUP, run, net, upstream: 'o/repo' });
        assert.equal(result.installed, true);
        assert.equal(calls, 2);
        assert.deepEqual(waits, [60]);
        assert.equal(events[0]?.kind, 'net.retry');
        assert.equal(events[0]?.data?.command, 'install');
      });
    });
  });

  test('a second network failure is thrown, and another error is not retried', async () => {
    await withHarness(async ({ net, waits }) => {
      await withRepo(async (dir) => {
        let calls = 0;
        await assert.rejects(installDependencies(dir, { ...LOOKUP, run: async () => Promise.reject(new Error(`socket hang up ${calls++}`)), net }), /socket hang up/);
        assert.equal(calls, 2);
        assert.deepEqual(waits, [60]);
        calls = 0;
        await assert.rejects(installDependencies(dir, { ...LOOKUP, run: async () => Promise.reject(new Error(`bad ${calls++}`)), net }), /bad 0/);
        assert.equal(calls, 1);
      });
    });
    for (const text of ['ETIMEDOUT', 'EAI_AGAIN', 'ENOTFOUND', 'network']) assert.ok(INSTALL_POLICY.transient(`x ${text} y`), text);
  });
});
