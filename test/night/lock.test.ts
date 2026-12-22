import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { acquireLock, LOCK_FILE, pidIsAlive } from '../../src/night/lock.ts';

const dirs: string[] = [];
after(async () => {
  for (const dir of dirs) await rm(dir, { recursive: true, force: true });
});

async function stateDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'winshift-lock-'));
  dirs.push(dir);
  return dir;
}

test('a second night is refused while the first one lives, and may start after the release', async () => {
  const dir = await stateDir();
  const first = await acquireLock(dir, { pid: 111, isAlive: () => true });
  assert.equal(JSON.parse(await readFile(first.file, 'utf8')).pid, 111);
  await assert.rejects(acquireLock(dir, { pid: 222, isAlive: () => true }), /another night is running \(pid 111/);
  await first.release();
  assert.equal(existsSync(first.file), false);
  const second = await acquireLock(dir, { pid: 222, isAlive: () => true });
  assert.equal(second.tookOverFrom, undefined);
  await second.release();
});

test('a lock whose pid is dead is taken over, and says from whom', async () => {
  const dir = await stateDir();
  await writeFile(join(dir, LOCK_FILE), '{"pid":4242}\n');
  const lock = await acquireLock(dir, { pid: 5, isAlive: (pid) => pid !== 4242 });
  assert.equal(lock.tookOverFrom, 4242);
  assert.equal(JSON.parse(await readFile(lock.file, 'utf8')).pid, 5);
  await lock.release();
});

test('an unreadable lock file is taken over; release leaves another owner\'s lock alone', async () => {
  const dir = await stateDir();
  await writeFile(join(dir, LOCK_FILE), 'garbage');
  const lock = await acquireLock(dir, { pid: 7 });
  await writeFile(lock.file, '{"pid":8}\n');
  await lock.release();
  assert.equal(existsSync(lock.file), true);
});

test('pidIsAlive knows this process and not an impossible pid', () => {
  assert.equal(pidIsAlive(process.pid), true);
  assert.equal(pidIsAlive(2 ** 31 - 2), false);
});
