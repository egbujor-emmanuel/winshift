import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import { classifyFailure } from '../../src/classify/rules.ts';
import { clusterFailures, clusterId, clusterTests, normaliseEvidence } from '../../src/diagnose/cluster.ts';
import type { ClassifiedFailure } from '../../src/intake/run.ts';
import { parseVitestEvidence } from '../../src/intake/parse/vitest-evidence.ts';
import { createRedactor } from '../../src/util/redact.ts';

function realFailures(): ClassifiedFailure[] {
  const text = readFileSync(new URL('../fixtures/reporters/vitest-evidence-json-schema.json', import.meta.url), 'utf8');
  return parseVitestEvidence(text, 'C:/work/json-schema').failures.map((failure) => ({ ...failure, classification: classifyFailure(failure) }));
}

function make(file: string, title: string, cls: ClassifiedFailure['classification']['cls'], evidence: string, message = 'm'): ClassifiedFailure {
  return { file, title, message, classification: { cls, rule: 'test', evidence } };
}

describe('normaliseEvidence and clusterId', () => {
  test('separators, case and whitespace do not change the id; the class does', () => {
    assert.equal(normaliseEvidence('  Src\\Bundle\\File.JSON  '), 'src/bundle/file.json');
    assert.equal(clusterId('PATH_SEPARATOR', 'a\\b'), clusterId('PATH_SEPARATOR', 'A/B'));
    assert.notEqual(clusterId('PATH_SEPARATOR', 'a/b'), clusterId('CASE_INSENSITIVE', 'a/b'));
    assert.match(clusterId('OTHER', ''), /^c-[0-9a-f]{12}$/);
  });
});

describe('byTitle clusters', () => {
  test('failures with no file give files: [] and byTitle: true; failures with a file do not', () => {
    const [nameless] = clusterFailures([make('', 'one', 'PATH_SEPARATOR', 'x\\y'), make('', 'two', 'PATH_SEPARATOR', 'x/y')]);
    assert.deepEqual(nameless?.files, []);
    assert.equal(nameless?.byTitle, true);
    const [named] = clusterFailures([make('test.js', 'one', 'PATH_SEPARATOR', 'x\\y')]);
    assert.deepEqual(named?.files, ['test.js']);
    assert.equal('byTitle' in (named ?? {}), false);
  });

  test('a file-less OTHER failure forms its own byTitle cluster', () => {
    const clusters = clusterFailures([make('', 'lone', 'OTHER', '', 'AssertionError: t.false() Value is not false')]);
    assert.equal(clusters.length, 1);
    assert.equal(clusters[0]?.byTitle, true);
  });
});

describe('clusterFailures', () => {
  test('same class and same normalised evidence share a cluster', () => {
    const clusters = clusterFailures([make('a.test.js', 'one', 'PATH_SEPARATOR', 'x\\y'), make('b.test.js', 'two', 'PATH_SEPARATOR', 'X/Y'), make('c.test.js', 'three', 'LINE_ENDINGS', 'x/y')]);
    assert.equal(clusters.length, 2);
    const path = clusters.find((c) => c.cls === 'PATH_SEPARATOR');
    assert.deepEqual(path?.failures.map((f) => f.title), ['one', 'two']);
    assert.deepEqual(path?.files, ['a.test.js', 'b.test.js']);
  });

  test('an OTHER failure joins a classified cluster of its file as knock-on, and is listed with the cluster tests', () => {
    const [cluster, ...rest] = clusterFailures([make('a.test.js', 'real', 'FILE_LOCK', 'EBUSY'), make('a.test.js', 'after', 'OTHER', '', 'boom')]);
    assert.equal(rest.length, 0);
    assert.deepEqual(cluster?.failures.map((f) => f.title), ['real']);
    assert.deepEqual(cluster?.knockOn.map((f) => f.title), ['after']);
    assert.deepEqual(clusterTests(cluster!).map((f) => f.title), ['real', 'after']);
  });

  test('an OTHER failure with no classified failure in its file is clustered on its first message line', () => {
    const clusters = clusterFailures([make('a.test.js', 'x', 'OTHER', '', 'same\nstack 1'), make('b.test.js', 'y', 'OTHER', '', 'same\nstack 2'), make('c.test.js', 'z', 'OTHER', '', 'other'), make('', 'nameless', 'OTHER', '', 'other')]);
    assert.equal(clusters.length, 2);
    assert.deepEqual(clusters.map((c) => c.failures.length).sort(), [2, 2]);
    assert.ok(clusters.every((c) => c.cls === 'OTHER' && c.knockOn.length === 0));
  });

  test('no failures, no clusters', () => {
    assert.deepEqual(clusterFailures([]), []);
  });

  test('the real json-schema evidence: every failure lands once, ids are stable and sorted, knock-ons share a file with their owner', () => {
    const failures = realFailures();
    assert.equal(failures.length, 30);
    const first = clusterFailures(failures);
    const second = clusterFailures([...failures].reverse());
    assert.deepEqual(first.map((c) => c.id), second.map((c) => c.id), 'the order of the failures does not change the ids');
    const classified = first.filter((c) => c.cls !== 'OTHER').map((c) => c.id);
    assert.deepEqual(classified, [...classified].sort());
    assert.equal(first.findIndex((c) => c.cls === 'OTHER') === -1 ? first.length : first.findIndex((c) => c.cls === 'OTHER'), classified.length, 'OTHER clusters come last');
    assert.equal(new Set(first.map((c) => c.id)).size, first.length);
    const listed = first.flatMap(clusterTests);
    assert.equal(listed.length, 30);
    assert.equal(new Set(listed).size, 30);
    for (const cluster of first) {
      assert.ok(cluster.failures.length > 0);
      for (const other of cluster.knockOn) {
        assert.equal(other.classification.cls, 'OTHER');
        assert.ok(cluster.failures.some((f) => f.file === other.file));
      }
    }
    const classes = new Set(first.map((c) => c.cls));
    for (const cls of ['SHORT_PATH', 'PATH_SEPARATOR', 'DRIVE_LETTER'] as const) assert.ok(classes.has(cls), cls);
    assert.ok(first.length < 30, 'failures with the same root cause are grouped');
  });
});

const HOME = 'C:\\Users\\User Name';
const fakeRedactor = createRedactor({
  home: HOME,
  tmp: `${HOME}\\AppData\\Local\\Temp`,
  realpath: (path) => {
    if (path === HOME || path === `${HOME}\\AppData\\Local\\Temp`) return path;
    if (path === 'C:\\Users\\USERNA~1') return HOME;
    throw new Error(`ENOENT ${path}`);
  },
});

describe('clustering by root cause', () => {
  test('the real json-schema fixture: at most 5 clusters, no profile name or temp suffix, stable ids', () => {
    const failures = realFailures();
    const first = clusterFailures(failures, { redact: fakeRedactor });
    const second = clusterFailures([...failures].reverse(), { redact: fakeRedactor });
    assert.ok(first.length <= 5, `got ${first.length} clusters`);
    assert.deepEqual(first.map((c) => c.id), second.map((c) => c.id));
    assert.equal(first.flatMap(clusterTests).length, 30);
    const text = JSON.stringify(first.map((c) => [c.id, c.evidence]));
    for (const banned of ['bJNPsA', '3FC75c', 'HziuWk', 'oC0427', 'USERNA~1', 'USERNA%7E1', 'User Name']) assert.ok(!text.includes(banned), banned);
    assert.deepEqual(new Set(first.filter((c) => c.cls !== 'OTHER').map((c) => c.cls)), new Set(['PATH_SEPARATOR', 'SHORT_PATH', 'DRIVE_LETTER']));
  });

  test('a drive-letter path and the file URL error are one cluster; short names, encoded or not, are one cluster', () => {
    const clusters = clusterFailures([make('a.test.js', 'a', 'DRIVE_LETTER', 'C:/'), make('b.test.js', 'b', 'DRIVE_LETTER', 'File URL path must be absolute'), make('c.test.js', 'c', 'SHORT_PATH', 'USERNA~1'), make('d.test.js', 'd', 'SHORT_PATH', 'USERNA%7E1')], { redact: fakeRedactor });
    assert.deepEqual(clusters.map((c) => c.failures.length).sort(), [2, 2]);
  });

  test('an OTHER failure joins the cluster with a failure in its top-level describe, from another file', () => {
    const [cluster, ...rest] = clusterFailures([make('a.test.js', 'Suite > real', 'FILE_LOCK', 'EBUSY'), make('z/b.test.js', 'Suite > after', 'OTHER', '', 'boom'), make('y/c.test.js', 'Elsewhere > after', 'OTHER', '', 'boom')]);
    assert.deepEqual(cluster?.knockOn.map((f) => f.title), ['Suite > after']);
    assert.deepEqual(rest.map((c) => c.cls), ['OTHER']);
  });

  test('an OTHER failure joins the only classified cluster of its directory, but not one of several', () => {
    const one = clusterFailures([make('src/x/a.test.js', 'a', 'FILE_LOCK', 'EBUSY'), make('src/x/b.test.js', 'b', 'OTHER', '', 'boom')]);
    assert.equal(one.length, 1);
    assert.deepEqual(one[0]?.knockOn.map((f) => f.title), ['b']);
    const two = clusterFailures([make('src/x/a.test.js', 'a', 'FILE_LOCK', 'EBUSY'), make('src/x/c.test.js', 'c', 'COMMAND_LENGTH', 'ENAMETOOLONG'), make('src/x/b.test.js', 'b', 'OTHER', '', 'boom')]);
    assert.deepEqual(two.map((c) => c.cls).slice(-1), ['OTHER']);
    assert.equal(two.length, 3);
  });

  test('OTHER clusters come after every classified cluster', () => {
    const failures = [make('o1.test.js', 'o1', 'OTHER', '', 'a'), make('o2.test.js', 'o2', 'OTHER', '', 'b'), make('c1.test.js', 'c1', 'FILE_LOCK', 'EBUSY'), make('c2.test.js', 'c2', 'COMMAND_LENGTH', 'ENAMETOOLONG')];
    const classes = clusterFailures(failures).map((c) => c.cls);
    assert.deepEqual(classes.slice(2), ['OTHER', 'OTHER']);
  });

  test('a cluster of more than 15 tests is split by file with distinct stable ids', () => {
    const failures = Array.from({ length: 20 }, (_, i) => make(`t${String(Math.floor(i / 4)).padStart(2, '0')}.test.js`, `n${i}`, 'FILE_LOCK', 'EBUSY'));
    const parts = clusterFailures(failures);
    assert.deepEqual(parts.map((c) => c.failures.length), [12, 8]);
    assert.equal(new Set(parts.map((c) => c.id)).size, 2);
    assert.deepEqual(clusterFailures([...failures].reverse()).map((c) => c.id), parts.map((c) => c.id));
    assert.equal(new Set(parts[0]?.files).size, 3);
  });
});
