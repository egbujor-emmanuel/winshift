import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  backslashPathTokens,
  fileUrlDriveDifference,
  firstBackslashToken,
  firstCaseOnlyMatch,
  inlineEnvRejection,
  quoteFreeTokens,
  sameLineSequence,
  slashTokens,
} from '../../src/classify/scan.ts';

describe('fileUrlDriveDifference', () => {
  test('returns the drive prefix that only one side has', () => {
    assert.equal(fileUrlDriveDifference('file:///a/b', 'file:///C:/a/b'), 'C:/');
    assert.equal(fileUrlDriveDifference('x file:///c:\\a', 'file:///a'), 'c:\\');
    assert.equal(fileUrlDriveDifference('file:///E:', 'file:///a'), 'E:');
  });

  test('undefined when both or neither side has a drive, or a side has no file URL', () => {
    assert.equal(fileUrlDriveDifference('file:///C:/a', 'file:///C:/b'), undefined);
    assert.equal(fileUrlDriveDifference('file:///a', 'file:///b'), undefined);
    assert.equal(fileUrlDriveDifference('file:///C:/a', 'C:/a'), undefined);
    assert.equal(fileUrlDriveDifference('file:///C:/a', 'file:///x/a file:///C:/a'), undefined);
  });

  test('a path segment that merely starts with a letter and colon word is not a drive', () => {
    assert.equal(fileUrlDriveDifference('file:///ab:cd', 'file:///a'), undefined);
    assert.equal(fileUrlDriveDifference('file:///a:bc', 'file:///x'), undefined);
  });
});

describe('token helpers', () => {
  test('quoteFreeTokens splits on whitespace, quotes and backticks and drops empties', () => {
    assert.deepEqual(quoteFreeTokens(` a'b "c\`d\n`), ['a', 'b', 'c', 'd']);
    assert.deepEqual(quoteFreeTokens(''), []);
  });

  test('firstBackslashToken returns the first token with a backslash', () => {
    assert.equal(firstBackslashToken("x 'src\\a.js' y\\z"), 'src\\a.js');
    assert.equal(firstBackslashToken('no separators/here'), undefined);
  });

  test('backslashPathTokens needs a backslash run between name characters', () => {
    assert.deepEqual(backslashPathTokens('a\\b c\\\\d \\e f\\ g.\\h'), ['a\\b', 'c\\\\d', 'g.\\h']);
  });

  test('slashTokens keeps tokens with / or \\ and splits on shell metacharacters', () => {
    assert.deepEqual(slashTokens('a/b c|d\\e *f? plain <g/h>'), ['a/b', 'd\\e', 'g/h']);
  });
});

describe('sameLineSequence', () => {
  const eperm = /\bEPERM\b/i;
  const link = /\bsymlink\b/i;

  test('returns the text from the first match to the second on one line', () => {
    assert.equal(sameLineSequence('EPERM: no, symlink a', eperm, link), 'EPERM: no, symlink');
  });
  test('does not join matches across lines', () => {
    assert.equal(sameLineSequence('EPERM\nsymlink', eperm, link), undefined);
  });
  test('finds a later line after an earlier line without a second match', () => {
    assert.equal(sameLineSequence('EPERM x\nEPERM symlink', eperm, link), 'EPERM symlink');
  });
  test('ignores a line without the first match', () => {
    assert.equal(sameLineSequence('symlink only', eperm, link), undefined);
  });
});

describe('firstCaseOnlyMatch', () => {
  test('returns the first later candidate that differs only by case', () => {
    assert.equal(firstCaseOnlyMatch(['a', 'B', 'b', 'A']), 'A');
  });
  test('prefers the group whose first member comes first', () => {
    assert.equal(firstCaseOnlyMatch(['x', 'Y', 'y', 'X']), 'X');
  });
  test('ignores exact duplicates and unrelated values', () => {
    assert.equal(firstCaseOnlyMatch(['a', 'a', 'b']), undefined);
    assert.equal(firstCaseOnlyMatch([]), undefined);
  });
  test('agrees with a pairwise scan on random lists', () => {
    const pool = ['a', 'A', 'b', 'B', 'c'];
    for (let n = 0; n < 500; n++) {
      const list = Array.from({ length: n % 7 }, (_, i) => pool[(n * 31 + i * 17 + (n >> 2)) % pool.length] as string);
      let expected: string | undefined;
      outer: for (const [i, first] of list.entries()) {
        for (const second of list.slice(i + 1)) {
          if (first !== second && first.toLowerCase() === second.toLowerCase()) {
            expected = second;
            break outer;
          }
        }
      }
      assert.equal(firstCaseOnlyMatch(list), expected, JSON.stringify(list));
    }
  });
});

describe('inlineEnvRejection', () => {
  const phrase = ' is not recognized as an internal or external command';

  test('matches a quoted upper-case name', () => {
    assert.equal(inlineEnvRejection(`'NODE_ENV'${phrase},`), `'NODE_ENV'${phrase}`);
  });
  test('matches an unquoted assignment', () => {
    assert.equal(inlineEnvRejection(`x FOO=bar${phrase}`), `FOO=bar${phrase}`);
  });
  test('matches an unquoted upper-case name', () => {
    assert.equal(inlineEnvRejection(`NODE_ENV${phrase}`), `NODE_ENV${phrase}`);
  });
  test('rejects a lower-case bare word and a word that starts mid-word', () => {
    assert.equal(inlineEnvRejection(`node${phrase}`), undefined);
    assert.equal(inlineEnvRejection(`-NODE${phrase}`), `NODE${phrase}`);
  });
  test('rejects the phrase with nothing before it', () => {
    assert.equal(inlineEnvRejection(phrase.trimStart()), undefined);
    assert.equal(inlineEnvRejection(`'${phrase}`), undefined);
  });
  test('tries a later phrase after an earlier one fails', () => {
    assert.equal(inlineEnvRejection(`x${phrase}\nFOO${phrase}`), `FOO${phrase}`);
  });
});
