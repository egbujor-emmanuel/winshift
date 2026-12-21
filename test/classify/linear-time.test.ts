import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { classifyFailure } from '../../src/classify/rules.ts';
import type { FailureInput } from '../../src/classify/rules.ts';

// Generous so parallel test load cannot flake it; a super-linear pattern needs seconds at this size.
const BUDGET_MS = 1000;
const SIZE = 50_000;

function timed(input: FailureInput): { ms: number; cls: string } {
  const start = performance.now();
  const result = classifyFailure(input);
  return { ms: performance.now() - start, cls: result.cls };
}

function expectFast(input: FailureInput, label: string): string {
  const { ms, cls } = timed(input);
  assert.ok(ms < BUDGET_MS, `${label}: took ${ms.toFixed(0)} ms, budget ${BUDGET_MS} ms`);
  return cls;
}

describe('adversarial input stays linear (SonarQube typescript:S8786)', () => {
  test('inline-env: 50k characters of `A=` before no `is not recognized`', () => {
    expectFast({ message: 'A='.repeat(SIZE / 2) }, 'inline-env repeated assignment');
  });

  test('inline-env: 50k characters of `A=` followed by the phrase', () => {
    const message = `${'A='.repeat(SIZE / 2)} is not recognized as an internal or external command`;
    expectFast({ message }, 'inline-env with phrase');
  });

  test('inline-env: many phrases, none preceded by an operand', () => {
    const phrase = '- is not recognized as an internal or external command ';
    expectFast({ message: phrase.repeat(Math.ceil(SIZE / phrase.length)) }, 'inline-env phrases');
  });

  test('symlink-eperm and file-lock-eperm: 50k characters of `EPERM ` on one line', () => {
    expectFast({ message: 'EPERM '.repeat(SIZE / 6) }, 'EPERM repeated');
  });

  test('symlink-eperm: many lines that each hold EPERM only', () => {
    expectFast({ message: 'EPERM x\n'.repeat(SIZE / 8) }, 'EPERM lines');
  });

  test('path-separator-message: 50k characters of backslash runs', () => {
    expectFast({ message: 'a\\'.repeat(SIZE / 2) }, 'backslash runs');
  });

  test('path-separator-message: one 50k token of `a\\\\` pairs and a dangling dot', () => {
    expectFast({ message: `${'a\\\\'.repeat(SIZE / 3)}.` }, 'backslash pairs');
  });

  test('path-separator-diff: 50k characters with a backslash only at the end', () => {
    const expected = 'a'.repeat(SIZE);
    const actual = `${'a'.repeat(SIZE - 1)}\\`;
    expectFast({ message: 'x', expected, actual }, 'late backslash');
  });

  test('path-separator-url: 50k characters of the trigger phrase with no backslash path', () => {
    expectFast({ message: 'Invalid URL '.repeat(SIZE / 12) }, 'url phrase repeated');
  });

  test('path-separator-url: the phrase, then 12,500 distinct backslash tokens', () => {
    const tokens = Array.from({ length: SIZE / 4 }, (_, i) => `a\\${i}`).join(' ');
    expectFast({ message: `Invalid IRI ${tokens}` }, 'url with many tokens');
  });

  test('path-separator-url: the phrase, then one 50k token of backslash runs', () => {
    expectFast({ message: `InvalidIriError ${'a\\\\'.repeat(SIZE / 3)}.` }, 'url with one long token');
  });

  test('line-endings-escaped-cr: 50k characters of `\\r` escapes on each side', () => {
    const expected = 'a'.repeat(SIZE);
    expectFast({ message: 'x', expected, actual: `${'\\r'.repeat(SIZE / 2)}${expected}` }, 'escaped cr');
    expectFast({ message: 'x', expected: '\\r\\'.repeat(SIZE / 3), actual: '\\\\r'.repeat(SIZE / 3) }, 'escaped cr and backslashes');
  });

  test('case-insensitive-paths: one 50k path token with no repeated candidate', () => {
    expectFast({ message: `${'a/'.repeat(SIZE / 2)}` }, 'one long path');
  });

  test('path-separator-message: 12,500 distinct backslash tokens', () => {
    const message = Array.from({ length: SIZE / 4 }, (_, i) => `a\\${i}`).join(' ');
    expectFast({ message }, 'many backslash tokens');
  });

  test('case-insensitive-paths: 12,500 distinct slash tokens', () => {
    const message = Array.from({ length: SIZE / 4 }, (_, i) => `a/${i}`).join(' ');
    expectFast({ message }, 'many slash tokens');
  });

  test('drive-letter-file-url: 50k characters of `file:///` prefixes on each side', () => {
    const repeated = 'file:///a '.repeat(SIZE / 10);
    expectFast({ message: 'x', expected: repeated, actual: `${repeated}file:///C:/a` }, 'file url prefixes');
    expectFast({ message: 'x', expected: 'file:///'.repeat(SIZE / 8), actual: 'file://'.repeat(SIZE / 7) }, 'bare prefixes');
  });

  test('case-insensitive-paths: a 50k message of separator-free text', () => {
    expectFast({ message: 'a'.repeat(SIZE), expected: '/'.repeat(SIZE) }, 'slashes only');
  });

  test('short-path-8dot3: 50k characters of near-miss segments, one long token, many short-name tokens', () => {
    expectFast({ message: 'x', expected: 'abcdefg~1 '.repeat(SIZE / 10), actual: 'abcdef~ '.repeat(SIZE / 8) }, 'near misses');
    expectFast({ message: 'x', expected: 'a'.repeat(SIZE), actual: 'a~1/'.repeat(SIZE / 4) }, 'one long token');
    expectFast({ message: 'x', expected: '/USERNA~1/a '.repeat(SIZE / 12), actual: '/User/b '.repeat(SIZE / 8) }, 'many short tokens');
    expectFast({ message: 'x', expected: `${'%7E1'.repeat(SIZE / 4)}`, actual: `${'~1'.repeat(SIZE / 2)}` }, 'encoded tildes');
  });

  test('short-path-8dot3: short tokens against 50k one-character tokens that all end alike', () => {
    const actual = Array.from({ length: SIZE / 2 }, () => 'a').join(' ');
    expectFast({ message: 'x', expected: 'C:/a/USERNA~1/a '.repeat(SIZE / 16), actual }, 'tokens against tokens');
  });

  test('path-separator-diff-lines: 50k diff lines, and one 50k pair of backslash runs', () => {
    const diff = `${'- a\\b\n'.repeat(SIZE / 6)}${'+ a\\c\n'.repeat(SIZE / 6)}`;
    expectFast({ message: 'x', diff }, 'many diff lines');
    expectFast({ message: 'x', diff: `-${'a\\'.repeat(SIZE / 2)}.\n+${'a/'.repeat(SIZE / 2)}x` }, 'one long pair');
    expectFast({ message: 'x', diff: `${'@@\n'.repeat(SIZE / 3)}` }, 'many hunks');
  });

  test('drive-letter-file-url-error: 50k characters of a near-miss code in actual and on + lines', () => {
    expectFast({ message: 'x', actual: 'ERR_INVALID_FILE_URL_PAT '.repeat(SIZE / 25) }, 'near-miss in actual');
    expectFast({ message: 'x', diff: '+ File URL path must be absolut\n'.repeat(SIZE / 32) }, 'near-miss on + lines');
  });
});

describe('adversarial input still classifies correctly', () => {
  test('a long prefix does not hide an inline-env rejection', () => {
    const message = `${'A='.repeat(SIZE / 2)} 'NODE_ENV' is not recognized as an internal or external command`;
    assert.equal(classifyFailure({ message }).cls, 'INLINE_ENV');
  });

  test('a long prefix does not hide a backslash path in an invalid IRI', () => {
    const message = `${'Invalid URL '.repeat(SIZE / 12)} ./src\\a\\b.json`;
    assert.equal(classifyFailure({ message }).rule, 'path-separator-url');
  });

  test('a long EPERM line before a real symlink failure on a later line', () => {
    const message = `${'EPERM '.repeat(SIZE / 6)}\nEPERM: operation not permitted, symlink 'a' -> 'b'`;
    assert.equal(classifyFailure({ message }).cls, 'SYMLINK_PRIVILEGE');
  });
});
