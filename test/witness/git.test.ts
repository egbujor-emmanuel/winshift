import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { git, gitEnvironment } from '../../src/witness/git.ts';
import { GitError } from '../../src/witness/git-error.ts';

describe('gitEnvironment', () => {
  test('withholds every GitHub token of ours and turns prompts off', () => {
    const saved = { ...process.env };
    Object.assign(process.env, { GITHUB_TOKEN: 'a', GH_TOKEN: 'b', GITHUB_PAT: 'c' });
    try {
      const env = gitEnvironment({ GIT_CONFIG_COUNT: '1' });
      for (const name of ['GITHUB_TOKEN', 'GH_TOKEN', 'GITHUB_PAT']) assert.equal(env[name], undefined, name);
      assert.equal(env.GIT_TERMINAL_PROMPT, '0');
      assert.equal(env.GIT_CONFIG_COUNT, '1');
    } finally {
      for (const name of ['GITHUB_TOKEN', 'GH_TOKEN', 'GITHUB_PAT']) {
        if (saved[name] === undefined) delete process.env[name];
        else process.env[name] = saved[name];
      }
    }
  });
});

describe('git', () => {
  test('a relative WINSHIFT_GIT rejects with a GitError instead of searching PATH', async () => {
    const saved = process.env.WINSHIFT_GIT;
    process.env.WINSHIFT_GIT = 'git';
    try {
      await assert.rejects(git(['--version'], { cwd: process.cwd() }), (error) => error instanceof GitError && /WINSHIFT_GIT/.test(error.message));
    } finally {
      if (saved === undefined) delete process.env.WINSHIFT_GIT;
      else process.env.WINSHIFT_GIT = saved;
    }
  });
});
