import assert from 'node:assert/strict';
import { after, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { runAttempt, tirionArguments } from '../../src/fix/tirion.ts';
import { QUOTA_LINE, failResult, fakeTirion, okResult } from './fake.ts';
import type { FakeTirion } from './fake.ts';

const fakes: FakeTirion[] = [];
after(async () => {
  for (const fake of fakes) await fake.cleanup();
});

async function attempt(steps: Parameters<typeof fakeTirion>[0], extra: { resume?: string; env?: NodeJS.ProcessEnv } = {}) {
  const fake = await fakeTirion(steps);
  fakes.push(fake);
  const binary = fake.env.WINSHIFT_TIRION as string;
  const result = await runAttempt({ binary, cwd: process.cwd(), prompt: 'fix it', timeoutSeconds: 30, env: { ...fake.env, ...extra.env }, ...(extra.resume === undefined ? {} : { resume: extra.resume }) });
  return { result, fake };
}

test('the arguments are exactly the headless contract', () => {
  assert.deepEqual(tirionArguments({ prompt: 'P', timeoutSeconds: 90 }), ['--prompt', 'P', '--format', 'result-json', '--access', 'workspace', '--prompt-permission-mode', 'auto-approve-ask', '--timeout', '90']);
  assert.deepEqual(tirionArguments({ prompt: 'P', timeoutSeconds: 90, resume: 's-1' }).slice(0, 2), ['--resume', 's-1']);
});

describe('runAttempt', () => {
  test('a good run gives the parsed result', async () => {
    const { result, fake } = await attempt([{ result: okResult('s-1') }]);
    assert.ok(result.kind === 'ran' && result.exitCode === 0 && result.result?.sessionId === 's-1' && !result.streamFailed);
    assert.deepEqual((await fake.calls())[0]?.argv.slice(0, 2), ['--prompt', 'fix it']);
  });

  test('the quota line on stderr is parsed', async () => {
    const { result } = await attempt([{ stderr: QUOTA_LINE, exit: 1 }]);
    assert.ok(result.kind === 'ran' && result.quota?.resetsAt === '2026-12-21 20:10' && result.result === undefined);
  });

  test('a stream failure and an unparseable stdout are recorded, not thrown', async () => {
    const { result } = await attempt([{ stderr: 'error: provider stream failed', stdout: 'garbage', exit: 1 }]);
    assert.ok(result.kind === 'ran' && result.streamFailed && result.parseDetail !== undefined && result.exitCode === 1);
  });

  test('a program that cannot start is a not-run attempt', async () => {
    const result = await runAttempt({ binary: fileURLToPath(new URL('../fixtures/nope.exe', import.meta.url)), cwd: process.cwd(), prompt: 'x', timeoutSeconds: 5 });
    assert.equal(result.kind, 'not-run');
  });

  test('SONAR_TOKEN, GITHUB_TOKEN, GH_TOKEN and GITHUB_PAT never reach Tirion', async () => {
    const fake = await fakeTirion([{ result: failResult('s') }]);
    fakes.push(fake);
    const env = { ...fake.env, SONAR_TOKEN: 'secret-a', GITHUB_TOKEN: 'secret-b', GH_TOKEN: 'secret-c', GITHUB_PAT: 'secret-d' };
    const result = await runAttempt({ binary: fake.env.WINSHIFT_TIRION as string, cwd: process.cwd(), prompt: 'x', timeoutSeconds: 5, env });
    assert.equal(result.kind, 'ran');
    assert.deepEqual((await fake.calls())[0]?.secrets, []);
  });
});
