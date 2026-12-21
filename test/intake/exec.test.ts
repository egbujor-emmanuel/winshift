import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { RunnerCommand } from '../../src/intake/command.ts';
import { runCommand, runnerEnvironment } from '../../src/intake/exec.ts';

function command(script: string, overrides: Partial<RunnerCommand> = {}): RunnerCommand {
  return {
    runner: 'node-test',
    file: process.execPath,
    args: ['-e', script],
    cwd: process.cwd(),
    report: { kind: 'stdout', format: 'tap' },
    timeoutMs: 20_000,
    maxOutputBytes: 1_000_000,
    ...overrides,
  };
}

describe('runCommand', () => {
  test('captures stdout, stderr and a zero exit code', async () => {
    const outcome = await runCommand(command("console.log('out'); console.error('err')"));
    assert.equal(outcome.kind, 'exited');
    assert.ok(outcome.kind === 'exited' && outcome.exitCode === 0);
    assert.ok(outcome.kind === 'exited' && outcome.stdout.trim() === 'out' && outcome.stderr.trim() === 'err');
  });

  test('a non-zero exit code is an outcome, not an error', async () => {
    const outcome = await runCommand(command('process.exit(3)'));
    assert.ok(outcome.kind === 'exited' && outcome.exitCode === 3);
  });

  test('a hanging runner times out and its process is killed', async () => {
    const started = performance.now();
    const outcome = await runCommand(command('setTimeout(() => {}, 60000)', { timeoutMs: 400 }));
    assert.equal(outcome.kind, 'timeout');
    assert.ok(performance.now() - started < 15_000);
  });

  test('output over the limit is reported and the runner is killed', async () => {
    const outcome = await runCommand(command("process.stdout.write('x'.repeat(100000)); setTimeout(() => {}, 60000)", { maxOutputBytes: 1000 }));
    assert.equal(outcome.kind, 'output-too-large');
  });

  test('a runner that cannot start is a spawn-failed outcome', async () => {
    const outcome = await runCommand(command('', { file: 'winshift-no-such-program', args: [] }));
    assert.equal(outcome.kind, 'spawn-failed');
  });

  test('a runner killed by a signal is a killed outcome', { skip: process.platform === 'win32' }, async () => {
    const outcome = await runCommand(command("process.kill(process.pid, 'SIGKILL')"));
    assert.equal(outcome.kind, 'killed');
  });
});

describe('runnerEnvironment', () => {
  test('drops secrets, colour and the node:test context; sets CI mode', () => {
    const env = runnerEnvironment({
      GITHUB_TOKEN: 'a',
      GEMINI_API_KEY: 'b',
      NVIDIA_API_KEY: 'c',
      SONAR_TOKEN: 'd',
      NODE_TEST_CONTEXT: 'child-v8',
      FORCE_COLOR: '1',
      PATH: 'keep',
    });
    assert.deepEqual(env, { PATH: 'keep', CI: '1', NO_COLOR: '1' });
  });
});
