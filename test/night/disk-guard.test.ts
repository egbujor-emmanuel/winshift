import assert from 'node:assert/strict';
import { test } from 'node:test';
import { freeGb, lowDiskReason, minFreeGb } from '../../src/night/disk-guard.ts';
import type { StatFs } from '../../src/night/disk-guard.ts';
import type { RunLog } from '../../src/log/events.ts';

const GB = 1024 ** 3;
function fakeStat(gb: number): StatFs {
  return async () => ({ bavail: gb, bsize: GB });
}
function fakeLog(): { log: RunLog; events: Array<{ kind: string; data: Record<string, unknown> }> } {
  const events: Array<{ kind: string; data: Record<string, unknown> }> = [];
  const log = { event: (kind: string, data: Record<string, unknown> = {}) => (events.push({ kind, data }), { ts: '', seq: events.length, kind }) } as unknown as RunLog;
  return { log, events };
}

test('2 GB free defers with the reason low disk and logs disk.low', async () => {
  const { log, events } = fakeLog();
  const reason = await lowDiskReason({ env: {}, log, statfs: fakeStat(2) }, 'x', { repo: 'a/b' });
  assert.match(reason ?? '', /^low disk/);
  assert.equal(events[0]?.kind, 'disk.low');
  assert.equal(events[0]?.data.freeGb, 2);
  assert.equal(events[0]?.data.repo, 'a/b');
});

test('20 GB free proceeds and logs nothing', async () => {
  const { log, events } = fakeLog();
  assert.equal(await lowDiskReason({ env: {}, log, statfs: fakeStat(20) }, 'x', {}), undefined);
  assert.equal(events.length, 0);
});

test('WINSHIFT_MIN_FREE_GB moves the line, and a bad value is a clear error', async () => {
  const { log } = fakeLog();
  assert.equal(await lowDiskReason({ env: { WINSHIFT_MIN_FREE_GB: '1' }, log, statfs: fakeStat(2) }, 'x', {}), undefined);
  assert.match((await lowDiskReason({ env: { WINSHIFT_MIN_FREE_GB: '10' }, log, statfs: fakeStat(2) }, 'x', {})) ?? '', /10 GB needed/);
  assert.equal(minFreeGb({ WINSHIFT_MIN_FREE_GB: ' ' }), 3);
  assert.throws(() => minFreeGb({ WINSHIFT_MIN_FREE_GB: 'lots' }), /WINSHIFT_MIN_FREE_GB must be a number/);
  assert.throws(() => minFreeGb({ WINSHIFT_MIN_FREE_GB: '-1' }), /WINSHIFT_MIN_FREE_GB/);
});

test('freeGb walks up to an existing parent on ENOENT and gives up on other errors', async () => {
  const seen: string[] = [];
  const statfs: StatFs = async (path) => {
    seen.push(path);
    if (seen.length < 3) throw Object.assign(new Error('missing'), { code: 'ENOENT' });
    return { bavail: 4n, bsize: BigInt(GB) };
  };
  assert.equal(await freeGb('/a/b/c', statfs), 4);
  assert.equal(seen.length, 3);
  assert.equal(await freeGb('/a', async () => { throw Object.assign(new Error('no'), { code: 'EACCES' }); }), undefined);
  assert.equal(await freeGb('/a', async () => { throw Object.assign(new Error('no'), { code: 'ENOENT' }); }), undefined);
});

test('an unreadable drive does not defer anything', async () => {
  const { log } = fakeLog();
  const statfs: StatFs = async () => { throw Object.assign(new Error('no'), { code: 'EACCES' }); };
  assert.equal(await lowDiskReason({ env: {}, log, statfs }, 'x', {}), undefined);
});
