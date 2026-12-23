/** Runs the committed demo script once, with no holds, and checks its exit code, counts line and redaction. */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readdir, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { redactProfile } from '../../src/util/redact.ts';

const SCRIPT = join(import.meta.dirname, '..', '..', 'scripts', 'pull-the-plug.ts');
const WORLD_PREFIX = 'winshift-plug-';

async function worlds(): Promise<Set<string>> {
  return new Set((await readdir(tmpdir())).filter((name) => name.startsWith(WORLD_PREFIX)));
}

interface Run {
  code: number | null;
  stdout: string;
  stderr: string;
}

/** Runs the script, then removes the world folders it made in the temp folder. */
async function runScript(args: string[], onStdout?: (chunk: string) => void): Promise<Run> {
  const before = await worlds();
  try {
    return await spawnScript(args, onStdout);
  } finally {
    for (const name of await worlds()) {
      if (!before.has(name)) await rm(join(tmpdir(), name), { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
    }
  }
}

function spawnScript(args: string[], onStdout?: (chunk: string) => void): Promise<Run> {
  return new Promise((done) => {
    const child = execFile(process.execPath, [SCRIPT, ...args], { windowsHide: true, maxBuffer: 10 * 1024 * 1024 }, (error, stdout, stderr) => {
      const failure = error as (Error & { code?: number | string }) | null;
      done({ code: failure === null ? 0 : typeof failure.code === 'number' ? failure.code : null, stdout, stderr });
    });
    if (onStdout !== undefined) child.stdout?.on('data', (chunk: Buffer | string) => onStdout(String(chunk)));
  });
}

test('the pull-the-plug script kills a night, resumes it and reports the counts', { timeout: 280_000 }, async () => {
  const run = await runScript(['--hold-before-kill', '0', '--hold-before-resume', '0']);
  const text = `${run.stdout}\n${run.stderr}`;
  assert.equal(run.code, 0, text);
  assert.match(run.stdout, /forks created: 1 {3}witness pushes: 2 {3}Tirion sessions: 2 \(killed, then redone\) {3}draft PRs: 1/);
  assert.match(run.stdout, /Watch it, from the repository root: node bin\/winshift\.ts view --run "/);
  if (process.platform === 'win32') assert.ok(run.stdout.includes('$env:TEMP\\winshift-plug-'), 'the folder is spelled with $env:TEMP');
  assert.match(run.stdout, /SIGKILL/);
  assert.match(run.stdout, /resume/);
  assert.match(run.stdout, /The night process is dead before writing its report\. Restarting it with resume\./);
  assert.match(run.stdout, /resume waits for the dead night's lock to go stale \(about 10 s\), then takes it over\./);
  assert.doesNotMatch(run.stdout, /report\.json: (true|false)/);
  assert.doesNotMatch(run.stdout, /^\$ winshift/m, 'no fake shell prompt');
  assert.equal(run.stdout.includes(homedir()), false, 'no profile path');
  assert.equal(run.stdout, redactProfile(run.stdout), 'nothing left for the redactor to hide');
});

test('the pull-the-plug script waits for an outside kill with --wait-for-kill', { timeout: 280_000 }, async () => {
  let killed = false;
  const run = await runScript(['--hold-before-resume', '0', '--wait-for-kill'], (chunk) => {
    const pid = /(?:Stop-Process -Id|kill -9) (\d+)/.exec(chunk)?.[1];
    if (pid !== undefined && !killed) {
      killed = true;
      process.kill(Number(pid), 'SIGKILL');
    }
  });
  const text = `${run.stdout}\n${run.stderr}`;
  assert.equal(killed, true, text);
  assert.equal(run.code, 0, text);
  assert.match(run.stdout, /Pull the plug yourself, from another terminal:/);
  assert.match(run.stdout, /forks created: 1 {3}witness pushes: 2 {3}Tirion sessions: 2 \(killed, then redone\) {3}draft PRs: 1/);
});

test('the pull-the-plug script rejects a hold outside 0 to 60 seconds', { timeout: 60_000 }, async () => {
  for (const args of [['--hold-before-kill', '61'], ['--hold-before-resume=-1'], ['--hold-before-kill', 'soon'], ['--hold-before-resume=']]) {
    const run = await runScript(args);
    assert.equal(run.code, 2, `${args.join(' ')}: ${run.stdout}${run.stderr}`);
    assert.match(run.stdout, /must be a number of seconds from 0 to 60/);
  }
  const root = await runScript(['--root', 'x']);
  assert.equal(root.code, 2, `${root.stdout}${root.stderr}`);
  assert.match(root.stdout, /^error: /m);
});
