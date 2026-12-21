import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import { classifyFailure } from '../../src/classify/rules.ts';
import { clusterFailures, clusterId, clusterTests, normaliseEvidence } from '../../src/diagnose/cluster.ts';
import type { ClassifiedFailure } from '../../src/intake/run.ts';
import { parseVitestEvidence } from '../../src/intake/parse/vitest-evidence.ts';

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
    assert.deepEqual(first.map((c) => c.id), [...first.map((c) => c.id)].sort());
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
