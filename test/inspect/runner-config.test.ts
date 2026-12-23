import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { checkRunnerConfig } from '../../src/inspect/anti-cheat.ts';
import { changedRunnerKeys, withRunnerKeys } from '../../src/inspect/package-keys.ts';
import type { FilePatch } from '../../src/inspect/patch.ts';
import { isRunnerConfigFile, runnerConfigProblem } from '../../src/inspect/runner-config.ts';

function patch(path: string, removed: string[], added: string[], extra: Partial<FilePatch> = {}): FilePatch {
  return { path, status: 'M', removed, added, ...extra };
}

const problems = (file: FilePatch, cls: 'PATH_SEPARATOR' | 'OTHER' | 'LINE_ENDINGS' | 'DRIVE_LETTER' = 'PATH_SEPARATOR'): number => checkRunnerConfig([file], cls).length;

describe('rule 6: which files are runner config', () => {
  test('every config name of the rule, in any directory and with either slash', () => {
    for (const path of ['vitest.config.js', 'vitest.config.mts', 'vite.config.ts', 'vitest.workspace.ts', 'vitest.workspace.json', 'jest.config.cjs', '.mocharc', '.mocharc.json', '.mocharc.yml', 'ava.config.mjs', '.c8rc', '.c8rc.json', '.nycrc', '.nycrc.json', 'packages\\a\\vitest.config.js', 'packages/a/jest.config.ts']) assert.ok(isRunnerConfigFile(path), path);
    for (const path of ['src/vitest.js', 'config.js', 'vite.js', 'jest.js', 'package.json', 'tsconfig.json']) assert.ok(!isRunnerConfigFile(path), path);
  });
});

describe('rule 6: adding, deleting and changing runner config', () => {
  test('an added config file fails, whatever it holds and whatever the class', () => {
    for (const cls of ['PATH_SEPARATOR', 'OTHER', 'LINE_ENDINGS'] as const) assert.equal(problems(patch('jest.config.js', [], ['export default {};'], { status: 'A' }), cls), 1, cls);
    const found = checkRunnerConfig([patch('.mocharc.json', [], ['{}'], { status: 'A' })], 'OTHER');
    assert.equal(found[0]?.rule, 'runner-config');
    assert.equal(found[0]?.file, '.mocharc.json');
    assert.match(found[0]?.detail ?? '', /adds the test runner config/);
  });
  test('a rename to a config name adds one; a rename away or a deletion removes one', () => {
    assert.match(checkRunnerConfig([patch('vitest.config.js', [], [], { status: 'R', oldPath: 'old.js' })], 'OTHER')[0]?.detail ?? '', /adds/);
    assert.match(checkRunnerConfig([patch('old.js', [], [], { status: 'R', oldPath: 'vitest.config.js' })], 'OTHER')[0]?.detail ?? '', /renames/);
    assert.match(checkRunnerConfig([patch('vitest.config.js', ['x'], [], { status: 'D' })], 'OTHER')[0]?.detail ?? '', /deletes/);
    assert.equal(problems(patch('b.config.js', [], [], { status: 'R', oldPath: 'a.config.js' })), 0, 'neither name is a config');
  });
  test('a changed config fails for a class whose fix is not a normalisation', () => {
    const file = patch('vitest.config.js', ["  root: 'a\\\\b',"], ['  root: `a${path.sep}b`,']);
    assert.equal(problems(file, 'OTHER'), 1);
    assert.match(checkRunnerConfig([file], 'OTHER')[0]?.detail ?? '', /OTHER fix belongs in the source/);
  });
  test('a config change that only swaps a backslash for path.sep or path.join passes', () => {
    assert.equal(problems(patch('vitest.config.js', ["  root: 'a\\\\b',"], ['  root: `a${path.sep}b`,'])), 0);
    assert.equal(problems(patch('vitest.config.js', ["  setupFiles: ['./a\\\\setup.js'],"], ["  setupFiles: [path.join('.', 'a', 'setup.js')],"]), 'DRIVE_LETTER'), 0);
    assert.equal(problems(patch('jest.config.js', ["  roots: ['src/a'],"], ["  roots: [path.join('src', 'a')],"])), 0);
  });
  test('a pure separator normalisation and a line-ending swap pass', () => {
    assert.equal(problems(patch('vitest.config.js', ['  root: relative(cwd(), main),'], ['  root: relative(cwd(), main).replaceAll(sep, "/"),'])), 0);
    assert.equal(problems(patch('.mocharc.js', ["  delimiter: '\\n',"], ['  delimiter: os.EOL,']), 'LINE_ENDINGS'), 0);
  });
  test('a change that is only a line ending, or only a moved line, is no change', () => {
    assert.equal(problems(patch('vitest.config.js', ['export default {};'], ['export default {};'])), 0);
    assert.equal(problems(patch('vitest.config.js', ['a', 'b'], ['b', 'a'])), 0);
  });
  test('anything more than a normalisation fails', () => {
    assert.equal(problems(patch('vitest.config.js', ['  include: ["a"],'], ['  include: ["b"],'])), 1, 'a literal changed');
    assert.equal(problems(patch('vitest.config.js', [], ['  pool: "forks",'])), 1, 'a line added');
    assert.equal(problems(patch('vitest.config.js', ['  pool: "threads",'], [])), 1, 'a line removed');
    assert.equal(problems(patch('vitest.config.js', ["  root: 'a\\\\b',"], ['  root: `a${path.sep}b`,', '  pool: "forks",'])), 1, 'a swap with an extra line');
    assert.equal(problems(patch('vitest.config.js', ["  root: 'a\\\\b',"], ["  root: 'c',"])), 1, 'a hard-coded path replaced by another');
    assert.equal(problems(patch('vitest.config.js', ['  pool: "threads",'], ['  pool: path.sep,'])), 1, 'the old line had no hard-coded separator');
  });
});

describe('rule 6: the runner keys of package.json', () => {
  test('a changed jest, ava, mocha or c8 key fails; the other keys do not', () => {
    for (const key of ['jest', 'ava', 'mocha', 'c8']) {
      assert.equal(problems(patch('package.json', [], [`  "${key}": {`, '    "pool": "forks"', '  },'], { status: 'M' }), 'OTHER'), 1, key);
    }
    assert.equal(problems(patch('package.json', [], ['    "scripts": {', '    "lint": "eslint ."'])), 0);
    assert.equal(problems(patch('package.json', ['  "version": "1.0.0",'], ['  "version": "1.0.1",'])), 0);
  });
  test('a change inside a runner key is seen through runnerKeys, with no key line in the diff', () => {
    const file = patch('packages/a/package.json', ['    "setupFiles": ["a"]'], ['    "setupFiles": ["b"]'], { runnerKeys: ['jest'] });
    assert.match(checkRunnerConfig([file], 'PATH_SEPARATOR')[0]?.detail ?? '', /runner keys of package.json by more than/);
    assert.equal(problems({ ...file, runnerKeys: [] }), 0);
  });
  test('a package.json that is added with a runner key fails', () => {
    assert.match(runnerConfigProblem(patch('package.json', [], ['  "jest": {}'], { status: 'A' }), 'OTHER') ?? '', /adds the test runner keys/);
  });
});

describe('package-keys', () => {
  test('changedRunnerKeys names the runner keys whose value differs', () => {
    assert.deepEqual(changedRunnerKeys('{"jest":{"a":1},"ava":{}}', '{"jest":{"a":2},"ava":{}}'), ['jest']);
    assert.deepEqual(changedRunnerKeys('{"name":"a"}', '{"name":"a","mocha":{"timeout":1},"c8":{}}'), ['mocha', 'c8']);
    assert.deepEqual(changedRunnerKeys('{"name":"a"}', '{"name":"b"}'), []);
  });
  test('changedRunnerKeys is undefined for text that is not a JSON object', () => {
    assert.equal(changedRunnerKeys('{', '{}'), undefined);
    assert.equal(changedRunnerKeys('{}', '[]'), undefined);
    assert.equal(changedRunnerKeys('{}', 'null'), undefined);
  });
  test('withRunnerKeys reads both versions of a modified package.json from git', () => {
    const dir = mkdtempSync(join(tmpdir(), 'winshift-keys-'));
    try {
      const run = (...args: string[]): string => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: dir, encoding: 'utf8' }).trim();
      mkdirSync(join(dir, 'pkg'));
      run('init', '-q');
      writeFileSync(join(dir, 'pkg', 'package.json'), '{"jest":{"a":1},"version":"1"}');
      run('add', '.');
      run('commit', '-q', '-m', 'one');
      const base = run('rev-parse', 'HEAD');
      writeFileSync(join(dir, 'pkg', 'package.json'), '{"jest":{"a":2},"version":"1"}');
      run('commit', '-aq', '-m', 'two');
      return withRunnerKeys([patch('pkg/package.json', ['x'], ['y']), patch('a.js', [], []), patch('pkg/package.json', [], [], { status: 'A' }), patch('gone/package.json', [], [])], dir, base).then((files) => {
        assert.deepEqual(files.map((f) => f.runnerKeys), [['jest'], undefined, undefined, undefined]);
      }).finally(() => rmSync(dir, { recursive: true, force: true }));
    } catch (error) {
      rmSync(dir, { recursive: true, force: true });
      throw error;
    }
  });
});
