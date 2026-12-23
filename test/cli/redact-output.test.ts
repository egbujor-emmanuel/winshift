import assert from 'node:assert/strict';
import { test } from 'node:test';
import { run } from '../../src/cli/main.ts';
import { createRedactor } from '../../src/util/redact.ts';

const LONG = 'C:\\Users\\Jane Doe';
const SHORT = 'C:\\Users\\JANEDO~1';

const redact = createRedactor({
  home: LONG,
  tmp: `${LONG}\\AppData\\Local\\Temp`,
  realpath: (path) => path.replace('JANEDO~1', 'Jane Doe'),
});

test('run() redacts the profile, long and 8.3, from stdout and stderr; the exit code is unchanged', async () => {
  const result = await run([`${LONG}\\bin\\tool.exe`], redact);
  assert.equal(result.code, 2);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /unknown command '<HOME>\\bin\\tool\.exe'/);
  assert.doesNotMatch(result.stderr, /Jane ?Doe|JANEDO/i);

  const short = await run([`${SHORT}\\AppData\\Local\\Temp\\winshift-doctor-1`], redact);
  assert.match(short.stderr, /unknown command '<TMP>\\winshift-doctor-1'/);
  assert.doesNotMatch(short.stderr, /Jane ?Doe|JANEDO/i);
});

test('run() redacts stdout too, and leaves text without a profile as it was', async () => {
  const help = await run(['--help'], redact);
  assert.equal(help.code, 0);
  assert.match(help.stdout, /^Usage: winshift <command>/);
  const witness = await run(['witness-run', '--project', `${LONG}\\p`], redact);
  assert.equal(witness.code, 2);
  assert.doesNotMatch(witness.stdout + witness.stderr, /Jane ?Doe|JANEDO/i);
});

test('run() without an injected redactor still works with the machine defaults', async () => {
  const result = await run(['bogus']);
  assert.equal(result.code, 2);
  assert.match(result.stderr, /unknown command 'bogus'/);
});
