// Test-only child process: `node night-child.ts <night|resume> <workDir> <configFile>`.
// The config file holds { cloneUrl, baseUrl, pushUrl }; the fake Tirion and GITHUB_TOKEN come from the environment.
import { readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { nightCommand, resumeCommand } from '../../src/cli/night.ts';

const [mode, workDir, configFile] = process.argv.slice(2);
if ((mode !== 'night' && mode !== 'resume') || workDir === undefined || configFile === undefined) {
  process.stderr.write('usage: night-child.ts <night|resume> <workDir> <configFile>\n');
  process.exit(2);
}
const config = JSON.parse(readFileSync(configFile, 'utf8')) as { cloneUrl: string; baseUrl: string; pushUrl: string };

// Virtual clock: sleeping advances the clock at once, so the watch phase runs its rounds to the stop time in moments.
let offsetMs = 0;
const now = (): number => Date.now() + offsetMs;
const sleep = async (ms: number): Promise<void> => {
  offsetMs += ms;
  await delay(1);
};

const deps = {
  workDir,
  now,
  sleep,
  // Read at each call, so a test can fix a bad clone URL while the night runs.
  cloneUrl: () => (JSON.parse(readFileSync(configFile, 'utf8')) as { cloneUrl: string }).cloneUrl,
  github: {
    baseUrl: config.baseUrl,
    pushUrl: config.pushUrl,
    winshiftRef: 'a'.repeat(40),
    fork: { sleep: async () => undefined, pollMs: 1 },
    wait: { sleep: (ms: number) => delay(Math.min(ms, 5)) },
    client: { sleep: (ms: number) => delay(Math.min(ms, 5)) },
  },
  tirionTimeoutSeconds: 120,
  reruns: 1,
};

const result = mode === 'night' ? await nightCommand(['--hours', '1'], deps) : await resumeCommand([], deps);
process.stdout.write(result.stdout);
process.stderr.write(result.stderr);
process.exitCode = result.code;
