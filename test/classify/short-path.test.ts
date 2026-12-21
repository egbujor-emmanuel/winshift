import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { classifyFailure, RULE_ORDER } from '../../src/classify/rules.ts';
import { shortPathDifference } from '../../src/classify/short-path.ts';

// Strings copied from test/fixtures/reporters/vitest-evidence-json-schema.json.
const SHORT_URL = 'file:///C:/Users/USERNA%7E1/AppData/Local/Temp/json-schema-HrzRbV/main.schema.json#/$defs/foo';
const LONG_URL = 'file:///C:/Users/User%20Name/AppData/Local/Temp/json-schema-HrzRbV/main.schema.json#/$defs/foo';
const SHORT_RELATIVE = '[\n  "..\\\\..\\\\..\\\\..\\\\..\\\\USERNA~1\\\\AppData\\\\Local\\\\Temp\\\\json-schema-Iq5pb5\\\\36.schema.json#/properties/bar/type",\n]';
const COLLAPSED_RELATIVE = '[\n  "../../../../AppData/Local/Temp/json-schema-Iq5pb5/36.schema.json#/properties/bar/type",\n]';

describe('shortPathDifference', () => {
  test('a short folder in a file URL against its long name, either way round', () => {
    assert.equal(shortPathDifference(SHORT_URL, LONG_URL), 'USERNA%7E1');
    assert.equal(shortPathDifference(LONG_URL, SHORT_URL), 'USERNA%7E1');
  });

  test('a raw tilde, in a path with doubled backslashes that collapsed to a shorter relative path', () => {
    assert.equal(shortPathDifference(SHORT_RELATIVE, COLLAPSED_RELATIVE), 'USERNA~1');
  });

  test('a short folder with nothing after it is compared by its head', () => {
    assert.equal(shortPathDifference('C:\\Users\\USERNA~1', 'C:\\Users\\UserName'), 'USERNA~1');
    assert.equal(shortPathDifference('USERNA~1', 'UserName'), undefined);
    assert.equal(shortPathDifference('file:///C:/Users/USERNA~1', 'file:///C:/Users/UserName'), 'USERNA~1');
  });

  test('the same short name on both sides is not a difference', () => {
    assert.equal(shortPathDifference(SHORT_URL, `${SHORT_URL}x`), undefined);
    assert.equal(shortPathDifference(SHORT_URL, SHORT_URL), undefined);
  });

  test('a different tail is a different path', () => {
    assert.equal(shortPathDifference(SHORT_URL, LONG_URL.replace('main.schema.json', 'other.schema.json')), undefined);
  });

  test('names that are not 8.3 segments are ignored', () => {
    for (const name of ['TOOLONGNAME~1', '~1', 'a~', 'USERNA~1x', 'abc~x']) {
      assert.equal(shortPathDifference(`C:/Users/${name}/a/b`, 'C:/Users/User/a/b'), undefined, name);
    }
  });

  test('nothing to compare', () => {
    assert.equal(shortPathDifference('', ''), undefined);
    assert.equal(shortPathDifference('USERNA~1', ''), undefined);
  });
});

describe('SHORT_PATH rule', () => {
  test('short against long in expected and actual', () => {
    const result = classifyFailure({ message: 'AssertionError: expected {} to have property', expected: SHORT_URL, actual: LONG_URL });
    assert.deepEqual(result, { cls: 'SHORT_PATH', rule: 'short-path-8dot3', evidence: 'USERNA%7E1' });
  });

  test('it reads the - and + diff lines when there is no expected or actual', () => {
    const diff = `- Expected\n+ Received\n\n  {\n-   "uri": "${SHORT_URL}",\n+   "uri": "${LONG_URL}",\n  }`;
    const result = classifyFailure({ message: 'x', diff });
    assert.deepEqual([result.cls, result.evidence], ['SHORT_PATH', 'USERNA%7E1']);
  });

  test('it wins over the separator and drive rules, which would also match', () => {
    const separator = classifyFailure({ message: 'x', expected: SHORT_RELATIVE, actual: COLLAPSED_RELATIVE.replaceAll('/', '\\') });
    assert.equal(separator.cls, 'SHORT_PATH');
    const drive = classifyFailure({ message: 'x', expected: SHORT_URL, actual: LONG_URL.replace('C:/', '') });
    assert.equal(drive.cls, 'SHORT_PATH');
    assert.ok(RULE_ORDER.indexOf('short-path-8dot3') < RULE_ORDER.indexOf('drive-letter-file-url-error'));
    assert.ok(RULE_ORDER.indexOf('short-path-8dot3') < RULE_ORDER.indexOf('path-separator-diff'));
  });

  test('a knock-on failure with no path text stays OTHER', () => {
    const result = classifyFailure({ message: "AssertionError: expected undefined to equal 'missing'", expected: '"missing"', actual: 'undefined' });
    assert.equal(result.cls, 'OTHER');
  });
});
