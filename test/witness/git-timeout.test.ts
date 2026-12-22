import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { GIT_POLICY } from '../../src/night/net-retry.ts';

// This file points WINSHIFT_GIT at node before git.ts resolves (and caches) its binary, so it gets a file of its own.
process.env.WINSHIFT_GIT = process.execPath;
const { git } = await import('../../src/witness/git.ts');

describe('git timeout', () => {
  test('a process killed by our timeout rejects with "timed out after N s", which is transient', async () => {
    const hang = ['-e', 'setTimeout(() => {}, 10000)'];
    await assert.rejects(git(hang, { cwd: process.cwd(), timeoutMs: 300 }), (error: Error) => {
      assert.match(error.message, /^git -e failed: timed out after 1 s$/);
      assert.ok(GIT_POLICY.transient(error.message));
      return true;
    });
  });

  test('an ordinary failure keeps its stderr and is not a timeout', async () => {
    await assert.rejects(git(['-e', 'console.error("fatal: nope"); process.exit(3)'], { cwd: process.cwd() }), (error: Error) => {
      assert.match(error.message, /fatal: nope/);
      assert.ok(!/timed out/.test(error.message));
      return true;
    });
  });
});
