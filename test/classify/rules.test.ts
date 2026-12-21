import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { classifyFailure, RULE_ORDER } from '../../src/classify/rules.ts';
import type { FailureClass, FailureInput } from '../../src/classify/rules.ts';

function expectClass(input: FailureInput, cls: FailureClass, rule?: string, evidence?: string): void {
  const result = classifyFailure(input);
  assert.equal(result.cls, cls, `rule ${result.rule}`);
  if (rule !== undefined) assert.equal(result.rule, rule);
  if (evidence !== undefined) assert.equal(result.evidence, evidence);
}

describe('Vitest evidence: drive letters in file URLs', () => {
  test('a drive letter on one side only, inside a larger value', () => {
    expectClass(
      {
        message: 'expected { schema: [Object] } to deeply equal { schema: [Object] }',
        expected: '{\n  "schema": "file:///schemas/a.schema.json#/not"\n}',
        actual: '{\n  "schema": "file:///C:/schemas/a.schema.json#/not"\n}',
      },
      'DRIVE_LETTER',
      'drive-letter-file-url',
      'C:/',
    );
  });

  test('it wins over another drive path that both sides share', () => {
    expectClass(
      { message: 'x', expected: 'C:\\work file:///a/b', actual: 'C:\\work file:///D%3A/a/b' },
      'DRIVE_LETTER',
      'drive-letter-file-url',
      'D%3A/',
    );
  });

  test('a drive letter on both sides, or no URL, is not this rule', () => {
    const both = classifyFailure({ message: 'x', expected: 'file:///C:/a', actual: 'file:///C:/b' });
    assert.notEqual(both.rule, 'drive-letter-file-url');
    const noUrl = classifyFailure({ message: 'x', expected: 'file:///a', actual: 'b' });
    assert.notEqual(noUrl.rule, 'drive-letter-file-url');
  });

  test('ERR_INVALID_FILE_URL_PATH and "File URL path must be absolute" in the message', () => {
    expectClass(
      { message: 'TypeError: File URL path must be absolute [code: ERR_INVALID_FILE_URL_PATH]' },
      'DRIVE_LETTER',
      'drive-letter-file-url-error',
      'File URL path must be absolute',
    );
    expectClass({ message: 'boom', stack: 'TypeError [ERR_INVALID_FILE_URL_PATH]: x\n    at fileURLToPath' }, 'DRIVE_LETTER', 'drive-letter-file-url-error', 'ERR_INVALID_FILE_URL_PATH');
    expectClass({ message: 'File URL path must be absolute' }, 'DRIVE_LETTER', 'drive-letter-file-url-error', 'File URL path must be absolute');
  });
});

describe('real Windows failures', () => {
  test('hyperjump-io/json-schema: backslash in expected path', () => {
    const expected = "The reference doesn't find a schema. '.reference-without-target-test-urVVZq/missing.schema.json' doesn't exist";
    const actual = "The reference doesn't find a schema. '.reference-without-target-test-urVVZq\\missing.schema.json' doesn't exist";
    expectClass(
      { message: 'Expected values to be strictly equal', expected, actual },
      'PATH_SEPARATOR',
      'path-separator-diff',
      '.reference-without-target-test-urVVZq\\missing.schema.json',
    );
  });

  test('sindresorhus/trash-cli: spawn ./cli.js ENOENT', () => {
    expectClass(
      { message: 'Command failed: spawn ./cli.js ENOENT', stack: 'Error: spawn ./cli.js ENOENT\n    at ChildProcess._handle.onexit' },
      'SHELL_SHIM',
      'shell-shim-spawn',
      'spawn ./cli.js ENOENT',
    );
  });

  test('create-servekit: NODE_ENV is not recognized', () => {
    expectClass(
      { message: "'NODE_ENV' is not recognized as an internal or external command," },
      'INLINE_ENV',
      'inline-env',
      "'NODE_ENV' is not recognized as an internal or external command",
    );
  });
});

describe('PATH_SEPARATOR', () => {
  test('positive: message holds both the backslash and forward-slash form', () => {
    expectClass(
      { message: "expected 'src/lib/a.js' but found 'src\\lib\\a.js'" },
      'PATH_SEPARATOR',
      'path-separator-message',
      'src\\lib\\a.js',
    );
  });
  test('negative: unrelated backslash path alone', () => {
    expectClass({ message: 'cannot open src\\lib\\a.js' }, 'OTHER', 'none');
  });
  test('negative: expected and actual differ in content, not separators', () => {
    expectClass({ message: 'x', expected: 'a/b', actual: 'a\\c' }, 'OTHER');
  });
});

describe('PATH_SEPARATOR inside a URL, URI or IRI', () => {
  const IRI = 'InvalidIriError: Invalid IRI-reference: ./src\\bundle\\file-schemas\\main.schema.json \u2014 "\\\\" isn\'t allowed in a path, at 5';
  test('positive: the real json-schema InvalidIriError, evidence is the backslash token', () => {
    expectClass({ message: IRI }, 'PATH_SEPARATOR', 'path-separator-url', './src\\bundle\\file-schemas\\main.schema.json');
  });
  test('positive: Node ERR_INVALID_URL and Invalid URL', () => {
    expectClass({ message: 'TypeError [ERR_INVALID_URL]: Invalid URL: file://C:\\work\\a.json' }, 'PATH_SEPARATOR', 'path-separator-url');
    expectClass({ message: 'Invalid URL "..\\lib\\x.js"' }, 'PATH_SEPARATOR', 'path-separator-url', '..\\lib\\x.js');
  });
  test('positive: the phrase "isn\'t allowed in a path" alone names the problem', () => {
    expectClass({ message: "bad ref a\\b.json: '\\\\' isn't allowed in a path" }, 'PATH_SEPARATOR', 'path-separator-url', 'a\\b.json:');
  });
  test('negative: an invalid URL without a backslash path stays OTHER', () => {
    expectClass({ message: 'Invalid URL: not a url' }, 'OTHER', 'none');
  });
  test('negative: a backslash path without an invalid-URL phrase stays OTHER', () => {
    expectClass({ message: 'cannot open src\\lib\\a.js' }, 'OTHER', 'none');
  });
  test('negative: the backslash path only in the stack does not count', () => {
    expectClass({ message: 'Invalid URL', stack: '    at load (C:\\work\\src\\a.js:1:1)' }, 'OTHER', 'none');
  });
});

describe('LINE_ENDINGS', () => {
  test('positive: CRLF versus LF', () => {
    expectClass({ message: 'not equal', expected: 'a\nb\n', actual: 'a\r\nb\r\n' }, 'LINE_ENDINGS', 'line-endings-diff', '\r\n');
  });
  test('positive: carriage return in the message', () => {
    expectClass({ message: 'bad line\r\nfoo' }, 'LINE_ENDINGS', 'line-endings-cr', '\r');
  });
  test('positive: escaped \\r\\n in an assertion diff', () => {
    expectClass({ message: "+ 'a\\r\\nb'" }, 'LINE_ENDINGS', 'line-endings-cr', '\\r\\n');
  });
  test('positive: expected and actual differ only by a printed \\r escape (Mocha, util.inspect)', () => {
    const expected = '[\n  "one"\n  "two"\n]';
    const actual = '[\n  "one\\r"\n  "two"\n]';
    expectClass({ message: 'not equal', expected, actual }, 'LINE_ENDINGS', 'line-endings-escaped-cr', '\\r');
  });
  test('negative: a \\r that starts a path segment is not a carriage return', () => {
    expectClass({ message: 'x', expected: 'src\\repo', actual: 'srcepo' }, 'OTHER');
  });
  test('negative: LF only and equal text', () => {
    expectClass({ message: 'not equal', expected: 'a\nb', actual: 'a\nb' }, 'OTHER');
  });
  test('negative: texts differ beyond line endings', () => {
    expectClass({ message: 'not equal', expected: 'a\nb', actual: 'a\r\nc' }, 'LINE_ENDINGS', 'line-endings-cr');
    expectClass({ message: 'not equal', expected: 'a\nb', actual: 'a\nc' }, 'OTHER');
  });
});

describe('FILE_LOCK', () => {
  test('positive: EBUSY', () => {
    expectClass({ message: "EBUSY: resource busy or locked, rmdir 'C:\\tmp\\x'" }, 'FILE_LOCK', 'file-lock-code', 'EBUSY');
  });
  test('positive: resource busy or locked alone', () => {
    expectClass({ message: 'resource busy or locked' }, 'FILE_LOCK', 'file-lock-code');
  });
  for (const op of ['unlink', 'rename', 'rmdir']) {
    test(`positive: EPERM on ${op}`, () => {
      expectClass(
        { message: `EPERM: operation not permitted, ${op} 'C:\\tmp\\x'` },
        'FILE_LOCK',
        'file-lock-eperm',
        `EPERM: operation not permitted, ${op}`,
      );
    });
  }
  test('positive: found through the stack', () => {
    expectClass({ message: 'failed', stack: 'Error: EBUSY: busy\n  at fs.rmSync' }, 'FILE_LOCK');
  });
  test('negative: EPERM on open is not a lock', () => {
    expectClass({ message: "EPERM: operation not permitted, open 'x'" }, 'OTHER');
  });
});

describe('SHELL_SHIM', () => {
  for (const name of ['npm', 'npx', 'pnpm', 'yarn', 'node-gyp', './scripts/run.js', '../bin/x.js']) {
    test(`positive: spawn ${name} ENOENT`, () => {
      expectClass({ message: `spawn ${name} ENOENT` }, 'SHELL_SHIM', 'shell-shim-spawn', `spawn ${name} ENOENT`);
    });
  }
  test('positive: not a valid Win32 application', () => {
    expectClass({ message: 'spawn UNKNOWN: %1 is not a valid Win32 application' }, 'SHELL_SHIM', 'shell-shim-win32', 'is not a valid Win32 application');
  });
  test('negative: spawn of some other program', () => {
    expectClass({ message: 'spawn git ENOENT' }, 'OTHER');
  });
  test('negative: bare js name without ./ prefix', () => {
    expectClass({ message: 'spawn cli.js ENOENT' }, 'OTHER');
  });
});

describe('INLINE_ENV', () => {
  test('positive: NAME=value form', () => {
    expectClass(
      { message: "'NODE_ENV=production' is not recognized as an internal or external command" },
      'INLINE_ENV',
      'inline-env',
      "'NODE_ENV=production' is not recognized as an internal or external command",
    );
  });
  test('negative: an ordinary missing command', () => {
    expectClass({ message: "'foo' is not recognized as an internal or external command" }, 'OTHER');
    expectClass({ message: "'npm' is not recognized as an internal or external command" }, 'OTHER');
  });
});

describe('SYMLINK_PRIVILEGE', () => {
  test('positive: EPERM on symlink', () => {
    expectClass(
      { message: "EPERM: operation not permitted, symlink 'a' -> 'b'" },
      'SYMLINK_PRIVILEGE',
      'symlink-eperm',
      'EPERM: operation not permitted, symlink',
    );
  });
  test('negative: symlink without EPERM', () => {
    expectClass({ message: "ENOENT: no such file or directory, symlink 'a' -> 'b'" }, 'OTHER');
  });
});

describe('CASE_INSENSITIVE', () => {
  test('positive: expected and actual paths differ only by case', () => {
    expectClass(
      { message: 'not equal', expected: 'src/Foo.js', actual: 'src/foo.js' },
      'CASE_INSENSITIVE',
      'case-insensitive-paths',
      'src/foo.js',
    );
  });
  test('positive: two paths in the message', () => {
    expectClass({ message: "expected 'C:/Users/Foo' to equal 'c:/users/foo'" }, 'CASE_INSENSITIVE');
  });
  test('negative: identical paths and plain words differing by case', () => {
    expectClass({ message: 'x', expected: 'src/foo.js', actual: 'src/foo.js' }, 'OTHER');
    expectClass({ message: 'x', expected: 'Hello', actual: 'hello' }, 'OTHER');
  });
});

describe('COMMAND_LENGTH', () => {
  for (const message of ['spawn ENAMETOOLONG', 'The command line is too long.', '[WinError 206] The filename or extension is too long']) {
    test(`positive: ${message}`, () => {
      expectClass({ message }, 'COMMAND_LENGTH', 'command-length');
    });
  }
  test('negative: long but unrelated message', () => {
    expectClass({ message: 'a'.repeat(9000) }, 'OTHER');
  });
});

describe('DRIVE_LETTER', () => {
  test('positive: drive path compared with a relative path', () => {
    expectClass(
      { message: 'paths differ', expected: 'fixtures/a.json', actual: 'D:/work/fixtures/a.json' },
      'DRIVE_LETTER',
      'drive-letter-compare',
      'D:/',
    );
    expectClass({ message: 'paths differ', expected: 'C:\\repo\\a.json', actual: 'a.json' }, 'DRIVE_LETTER', 'drive-letter-compare', 'C:\\');
  });
  test('positive: relative path across drives', () => {
    expectClass({ message: 'Cannot resolve relative path across drives' }, 'DRIVE_LETTER', 'drive-letter-phrase', 'relative path across drives');
  });
  test('negative: drive letters on both sides, or a URL', () => {
    expectClass({ message: 'x', expected: 'C:/a', actual: 'C:/b' }, 'OTHER');
    expectClass({ message: 'x', expected: 'http://example.com/a', actual: 'b' }, 'OTHER');
  });
});

describe('OTHER', () => {
  test('unmatched input returns rule none and empty evidence', () => {
    assert.deepEqual(classifyFailure({ message: 'expected 1 to equal 2' }), { cls: 'OTHER', rule: 'none', evidence: '' });
  });
});

describe('ordering', () => {
  test('documents the rule order', () => {
    assert.equal(RULE_ORDER[0], 'command-length');
    assert.ok(RULE_ORDER.indexOf('symlink-eperm') < RULE_ORDER.indexOf('file-lock-eperm'));
    assert.ok(RULE_ORDER.indexOf('line-endings-diff') < RULE_ORDER.indexOf('path-separator-diff'));
    assert.equal(RULE_ORDER.at(-1), 'case-insensitive-paths');
  });
  test('symlink EPERM beats file lock EPERM', () => {
    expectClass(
      { message: "EPERM: operation not permitted, unlink 'x'\nEPERM: operation not permitted, symlink 'a' -> 'b'" },
      'SYMLINK_PRIVILEGE',
    );
  });
  test('command length beats file lock', () => {
    expectClass({ message: 'EBUSY then ENAMETOOLONG' }, 'COMMAND_LENGTH');
  });
  test('file lock beats shell shim', () => {
    expectClass({ message: 'spawn npm ENOENT after EBUSY' }, 'FILE_LOCK');
  });
  test('line endings beat path separator', () => {
    expectClass({ message: 'x', expected: 'a/b\n', actual: 'a\\b\r\n' }, 'LINE_ENDINGS', 'line-endings-cr');
  });
  test('drive letter beats path separator', () => {
    expectClass({ message: "found 'C:\\a\\b' but expected 'C:/a/b'", expected: 'a/b', actual: 'C:\\a\\b' }, 'DRIVE_LETTER');
  });
  test('stack backslash paths alone do not trigger path rules', () => {
    expectClass({ message: 'boom', stack: 'at C:\\repo\\src\\a.js:1:1\n at /repo/src/a.js:1:1' }, 'OTHER');
  });
});

describe('input validation', () => {
  test('non-string message throws TypeError', () => {
    for (const bad of [undefined, null, 42, {}]) {
      assert.throws(() => classifyFailure({ message: bad } as unknown as FailureInput), {
        name: 'TypeError',
        message: /'message' must be a string/,
      });
    }
  });
  test('non-object input throws TypeError', () => {
    assert.throws(() => classifyFailure(null as unknown as FailureInput), TypeError);
  });
  test('non-string optional fields throw TypeError', () => {
    for (const field of ['stack', 'expected', 'actual']) {
      assert.throws(() => classifyFailure({ message: 'x', [field]: 5 } as unknown as FailureInput), {
        name: 'TypeError',
        message: new RegExp(`'${field}' must be a string`),
      });
    }
  });
});
