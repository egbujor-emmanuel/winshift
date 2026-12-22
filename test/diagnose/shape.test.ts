import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { decodeUrl, evidenceShape, readableEvidence, starTempNames } from '../../src/diagnose/shape.ts';
import { createRedactor } from '../../src/util/redact.ts';

const HOME = 'C:\\Users\\User Name';
const redactor = createRedactor({
  home: HOME,
  tmp: `${HOME}\\AppData\\Local\\Temp`,
  realpath: (path) => {
    if (path === HOME || path === `${HOME}\\AppData\\Local\\Temp`) return path;
    if (path === 'C:\\Users\\USERNA~1') return HOME;
    throw new Error('ENOENT');
  },
});
const shape = (cls: Parameters<typeof evidenceShape>[0], text: string): string => evidenceShape(cls, text, redactor);

describe('decodeUrl', () => {
  test('decodes valid escapes and ignores malformed ones', () => {
    assert.equal(decodeUrl('USERNA%7E1 a%20b'), 'USERNA~1 a b');
    assert.equal(decodeUrl('100%'), '100%');
    assert.equal(decodeUrl('%E4%BD bad'), '%E4%BD bad');
    assert.equal(decodeUrl('%C3%A9'), 'é');
  });
});

describe('starTempNames', () => {
  test('stars a mkdtemp suffix of six or more mixed characters and nothing else', () => {
    assert.equal(starTempNames('.validate-test-3FC75c\\person.json'), '.validate-test-*\\person.json');
    assert.equal(starTempNames('x/reference-without-target-test-bJNPsA/a.json'), 'x/reference-without-target-test-*/a.json');
    assert.equal(starTempNames('winshift-AbCdEf1234'), 'winshift-*');
    assert.equal(starTempNames('file-schemas/main'), 'file-schemas/main', 'one case only');
    assert.equal(starTempNames('release-20240101'), 'release-20240101', 'digits only');
    assert.equal(starTempNames('short-aB1'), 'short-aB1', 'fewer than six');
  });
});

describe('starTempNames: linear time', () => {
  test('a 50,000-character near-miss token is starred or left within 100 ms', () => {
    const near = `${'a-'.repeat(25_000)}!`;
    const start = performance.now();
    assert.equal(starTempNames(near), near);
    assert.equal(starTempNames(`x-${'a'.repeat(50_000)}-ab`), `x-${'a'.repeat(50_000)}-ab`);
    assert.equal(starTempNames(`${'-'.repeat(50_000)}`), '-'.repeat(50_000));
    assert.ok(performance.now() - start < 100);
  });
  test('the last hyphen splits the prefix from the suffix', () => {
    assert.equal(starTempNames('a-b-AbCdEf1'), 'a-b-*');
    assert.equal(starTempNames('a-AbCdEf1-b'), 'a-AbCdEf1-b');
  });
});

describe('readableEvidence', () => {
  test('decodes, removes the profile and temp directories, and stars temp names', () => {
    const text = readableEvidence('file:///C:/Users/User%20Name/AppData/Local/Temp/pkg-aB3dEf/x', redactor);
    assert.equal(text, 'file:///<TMP>/pkg-*/x');
    assert.equal(readableEvidence('C:\\Users\\USERNA~1\\proj', redactor), '<HOME>\\proj');
  });
});

describe('evidenceShape', () => {
  test('PATH_SEPARATOR keeps only relative or absolute', () => {
    const relative = ['./src\\bundle\\a.json', '..\\\\..\\\\folder\\\\root.json', 'moved\\\\110.schema.json#/type', '.validate-test-3FC75c\\\\p.json#/properties/age'];
    assert.deepEqual(new Set(relative.map((text) => shape('PATH_SEPARATOR', text))), new Set(['path:relative']));
    for (const text of ['C:\\Users\\x\\a.json', '/tmp/a\\b', '\\\\server\\share', `${HOME}\\a\\b`, `${HOME}\\AppData\\Local\\Temp\\a\\b`]) assert.equal(shape('PATH_SEPARATOR', text), 'path:absolute', text);
  });

  test('DRIVE_LETTER is one shape', () => {
    assert.equal(shape('DRIVE_LETTER', 'C:/'), shape('DRIVE_LETTER', 'File URL path must be absolute'));
  });

  test('SHORT_PATH: the profile short name, encoded or not, and another 8.3 name', () => {
    assert.equal(shape('SHORT_PATH', 'USERNA~1'), '<HOME>');
    assert.equal(shape('SHORT_PATH', 'USERNA%7E1'), '<HOME>');
    assert.equal(shape('SHORT_PATH', 'PROGRA~1'), '<SHORT>');
  });

  test('other classes keep their text', () => {
    assert.equal(shape('FILE_LOCK', 'EBUSY'), 'EBUSY');
    assert.equal(shape('FILE_LOCK', `${HOME}\\x.lock`), '<HOME>\\x.lock');
  });
});
