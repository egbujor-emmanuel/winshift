import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { loadPatients, parsePatients } from '../../src/night/patients.ts';

const SHA = 'a'.repeat(40);

describe('parsePatients', () => {
  test('accepts upstream, sha and notes', () => {
    assert.deepEqual(parsePatients([{ upstream: 'a/b', sha: SHA, notes: 'n' }, { upstream: 'c/d' }]), [{ upstream: 'a/b', sha: SHA, notes: 'n' }, { upstream: 'c/d' }]);
  });

  test('installScripts is an optional boolean, off unless given', () => {
    assert.deepEqual(parsePatients([{ upstream: 'a/b', installScripts: true }]), [{ upstream: 'a/b', installScripts: true }]);
    assert.throws(() => parsePatients([{ upstream: 'a/b', installScripts: 'yes' }]), /\[0\]\.installScripts must be true or false/);
  });

  test('packageDir is an optional relative POSIX path', () => {
    assert.deepEqual(parsePatients([{ upstream: 'a/b', packageDir: 'packages/web' }]), [{ upstream: 'a/b', packageDir: 'packages/web' }]);
    for (const packageDir of ['..', 'a/../b', '/abs', 'C:\\x', '-x', 'a\0b', '', 3]) {
      assert.throws(() => parsePatients([{ upstream: 'a/b', packageDir }]), /\[0\]\.packageDir /, JSON.stringify(packageDir));
    }
  });

  test('names the entry and the field of every problem', () => {
    assert.throws(() => parsePatients({}), /must hold a JSON array/);
    assert.throws(() => parsePatients([]), /lists no patient/);
    assert.throws(() => parsePatients(['x']), /patients\.json\[0\] must be an object/);
    assert.throws(() => parsePatients([{ upstream: 'nope' }]), /\[0\]\.upstream: invalid repository name/);
    assert.throws(() => parsePatients([{ upstream: 'a/b', sha: 'abc' }]), /\[0\]\.sha must be a full 40-character/);
    assert.throws(() => parsePatients([{ upstream: 'a/b', notes: 3 }]), /\[0\]\.notes must be a string/);
    assert.throws(() => parsePatients([{ upstream: 'a/b', extra: 1 }]), /unknown field "extra"/);
    assert.throws(() => parsePatients([{ upstream: 'a/b' }, { upstream: 'A/B' }]), /lists A\/B twice/);
  });

  test('refuses more patients than the limit', () => {
    assert.throws(() => parsePatients(Array.from({ length: 201 }, (_, i) => ({ upstream: `o/r${i}` }))), /the limit is 200/);
  });
});

describe('loadPatients', () => {
  test('reads a file, and says why it cannot', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'winshift-patients-'));
    try {
      const good = join(dir, 'good.json');
      await writeFile(good, '[{"upstream":"a/b"}]');
      assert.deepEqual(await loadPatients(good), [{ upstream: 'a/b' }]);
      await writeFile(join(dir, 'bad.json'), '{oops');
      await assert.rejects(loadPatients(join(dir, 'bad.json')), /is not valid JSON/);
      await assert.rejects(loadPatients(join(dir, 'missing.json')), /cannot read/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('the shipped starter file is valid', async () => {
    const patients = await loadPatients(join(import.meta.dirname, '..', '..', 'patients.json'));
    assert.deepEqual(patients.map((patient) => patient.upstream), ['hyperjump-io/json-schema', 'sindresorhus/trash-cli', 'KaotoIO/kaoto']);
  });
});
