import assert from 'node:assert/strict';
import { test } from 'node:test';
import { run, usage } from '../../src/cli/main.ts';

test('--help prints usage naming every command and exits 0', async () => {
  const result = await run(['--help']);
  assert.equal(result.code, 0);
  assert.equal(result.stdout, usage());
  for (const name of ['night', 'resume', 'report', 'doctor', 'witness-run']) {
    assert.match(result.stdout, new RegExp(name));
  }
});

test('unknown command exits 2 with usage on stderr', async () => {
  const result = await run(['bogus']);
  assert.equal(result.code, 2);
  assert.match(result.stderr, /unknown command 'bogus'/);
  assert.equal(result.stdout, '');
});

test('no arguments exits 2', async () => {
  assert.equal((await run([])).code, 2);
});

test('known but unimplemented command exits 1', async () => {
  const result = await run(['doctor']);
  assert.equal(result.code, 1);
  assert.match(result.stderr, /not implemented/);
});

test('witness-run with bad arguments exits 2 and says what is wrong', async () => {
  const result = await run(['witness-run', '--project', 'x']);
  assert.equal(result.code, 2);
  assert.match(result.stderr, /--project <dir> and --out <file> are required/);
});
