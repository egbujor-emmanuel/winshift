import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import { classifyFailure } from '../../../src/classify/rules.ts';
import { parseJestJson } from '../../../src/intake/parse/jest-json.ts';
import { ReporterParseError } from '../../../src/intake/types.ts';

const FIXTURE = new URL('../../fixtures/reporters/vitest-json-schema.json', import.meta.url);
const ROOT = 'C:/work/json-schema';

describe('Vitest JSON, real json-schema output from Windows', () => {
  const report = parseJestJson(readFileSync(FIXTURE, 'utf8'), ROOT);

  test('exact totals', () => {
    assert.equal(report.failed, 31);
    assert.equal(report.passed, 13_561);
    assert.equal(report.skipped, 24);
    assert.equal(report.total, 13_616);
    assert.equal(report.failures.length, 31);
  });

  test('files are project-relative with forward slashes', () => {
    for (const failure of report.failures) {
      assert.match(failure.file, /^src\/[\w./-]+\.test\.js$/, failure.file);
    }
    assert.equal(report.failures[0].file, 'src/bundle/bundle.test.js');
  });

  test('every record has a title, a message and a stack apart from the message', () => {
    for (const failure of report.failures) {
      assert.ok(failure.title.length > 0);
      assert.ok(failure.message.length > 0);
      assert.ok(!failure.message.includes('\n    at '), 'stack frames stay out of the message');
    }
    assert.ok(report.failures[0].stack?.includes('invalidIri'));
  });

  test('expected and actual come from the Chai message when it has them', () => {
    const moved = report.failures.find((failure) => failure.message.includes("moved\\110.schema.json#/type"));
    assert.ok(moved);
    assert.equal(moved.actual, "[ 'moved/110.schema.json#/type' ]");
    assert.equal(moved.expected, "[ 'moved\\110.schema.json#/type' ]");
  });

  test('a known backslash-path failure classifies as PATH_SEPARATOR', () => {
    const moved = report.failures.find((failure) => failure.message.includes("moved\\110.schema.json#/type"));
    assert.ok(moved);
    const result = classifyFailure(moved);
    assert.equal(result.cls, 'PATH_SEPARATOR');
    assert.equal(result.rule, 'path-separator-diff');
  });

  test('a drive-letter URL compared with a drive-less one classifies as DRIVE_LETTER', () => {
    const drive = report.failures.find((failure) => failure.message.includes('file:///C:/path/to/my%20schema.json'));
    assert.ok(drive);
    assert.equal(classifyFailure(drive).cls, 'DRIVE_LETTER');
  });

  test('every failure classifies without throwing (a lone backslash path with no counterpart is still OTHER)', () => {
    const classes = new Set(report.failures.map((failure) => classifyFailure(failure).cls));
    assert.ok(classes.has('PATH_SEPARATOR') && classes.has('OTHER'));
  });
});

describe('Jest JSON shape', () => {
  const suite = (extra: object): string => JSON.stringify({ testResults: [extra] });

  test('strips ANSI colour codes and reads the Expected/Received block', () => {
    const message = [
      '\u001b[2mexpect(\u001b[22m\u001b[31mreceived\u001b[39m\u001b[2m).\u001b[22mtoBe\u001b[2m(\u001b[22m\u001b[32mexpected\u001b[39m\u001b[2m)\u001b[22m',
      '',
      'Expected: \u001b[32m"a/b"\u001b[39m',
      'Received: \u001b[31m"a\\\\b"\u001b[39m',
      '    at Object.<anonymous> (C:\\proj\\a.test.js:3:20)',
    ].join('\n');
    const text = suite({
      name: 'C:\\proj\\a.test.js',
      status: 'failed',
      assertionResults: [{ status: 'failed', title: 'joins', ancestorTitles: ['path'], failureMessages: [message] }],
    });
    const { failures, total, failed, passed } = parseJestJson(text, 'C:\\proj');
    assert.equal(failures.length, 1);
    assert.equal(failures[0].file, 'a.test.js');
    assert.equal(failures[0].title, 'path joins');
    assert.ok(!failures[0].message.includes('\u001b'));
    assert.equal(failures[0].expected, '"a/b"');
    assert.equal(failures[0].actual, '"a\\\\b"');
    assert.ok(failures[0].stack?.startsWith('    at Object'));
    assert.deepEqual([total, failed, passed], [1, 1, 0]);
  });

  test('falls back to counting assertions when the totals are missing', () => {
    const text = suite({
      name: '/p/a.test.js',
      assertionResults: [
        { status: 'passed', title: 'a', failureMessages: [] },
        { status: 'pending', title: 'b', failureMessages: [] },
        { status: 'failed', title: 'c', failureMessages: ['Error: x'] },
      ],
    });
    const report = parseJestJson(text, '/p');
    assert.deepEqual([report.total, report.passed, report.failed, report.skipped], [3, 1, 1, 1]);
    assert.equal(report.failures[0].file, 'a.test.js');
    assert.equal(report.failures[0].message, 'Error: x');
  });

  test('a suite that failed to load becomes one failure', () => {
    const text = suite({ name: '/p/broken.test.js', status: 'failed', message: 'Cannot find module', assertionResults: [] });
    const { failures } = parseJestJson(text, '/p');
    assert.equal(failures.length, 1);
    assert.equal(failures[0].message, 'Cannot find module');
    assert.equal(failures[0].file, 'broken.test.js');
  });

  test('rejects output that is not the Jest shape', () => {
    assert.throws(() => parseJestJson('not json', '/p'), ReporterParseError);
    assert.throws(() => parseJestJson('[]', '/p'), /testResults/);
    assert.throws(() => parseJestJson('{"testResults":[1]}', '/p'), /not an object/);
  });

  test('rejects output over the size limit', () => {
    assert.throws(() => parseJestJson(suite({ name: 'x' }), '/p', 10), /over the limit/);
  });
});
