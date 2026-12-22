import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { resolveGitBinary } from '../../src/witness/git-binary.ts';
import { GitError } from '../../src/witness/git-error.ts';

const WIN_GIT = 'C:\\Program Files\\Git\\cmd\\git.exe';
const only = (...present: string[]) => (path: string) => present.includes(path);

describe('resolveGitBinary', () => {
  test('a relative WINSHIFT_GIT is refused', () => {
    assert.throws(() => resolveGitBinary({ WINSHIFT_GIT: 'git.exe' }, 'win32', () => true), (error) => error instanceof GitError && /must be an absolute path/.test(error.message));
    assert.throws(() => resolveGitBinary({ WINSHIFT_GIT: 'bin/git' }, 'linux', () => true), /must be an absolute path/);
  });

  test('a WINSHIFT_GIT that does not exist is refused', () => {
    assert.throws(() => resolveGitBinary({ WINSHIFT_GIT: 'D:\\tools\\git.exe' }, 'win32', () => false), /does not exist: D:\\tools\\git\.exe/);
  });

  test('an absolute, existing WINSHIFT_GIT wins over the fixed places', () => {
    assert.equal(resolveGitBinary({ WINSHIFT_GIT: '/opt/git/bin/git' }, 'linux', () => true), '/opt/git/bin/git');
    assert.equal(resolveGitBinary({ WINSHIFT_GIT: 'D:\\tools\\git.exe' }, 'win32', only('D:\\tools\\git.exe', WIN_GIT)), 'D:\\tools\\git.exe');
  });

  test('the Windows fixed path is chosen when it exists, with and without ProgramFiles', () => {
    assert.equal(resolveGitBinary({}, 'win32', only(WIN_GIT)), WIN_GIT);
    assert.equal(resolveGitBinary({ ProgramFiles: 'D:\\Apps' }, 'win32', only('D:\\Apps\\Git\\cmd\\git.exe')), 'D:\\Apps\\Git\\cmd\\git.exe');
    const x86 = 'C:\\Program Files (x86)\\Git\\cmd\\git.exe';
    assert.equal(resolveGitBinary({ 'ProgramFiles(x86)': 'C:\\Program Files (x86)' }, 'win32', only(x86)), x86);
  });

  test('the Linux paths are chosen when they exist', () => {
    assert.equal(resolveGitBinary({}, 'linux', only('/usr/bin/git', '/usr/local/bin/git')), '/usr/bin/git');
    assert.equal(resolveGitBinary({}, 'linux', only('/usr/local/bin/git')), '/usr/local/bin/git');
  });

  test('nothing found gives the clear error', () => {
    assert.throws(() => resolveGitBinary({}, 'linux', () => false), (error) => error instanceof GitError && /set WINSHIFT_GIT/.test(error.message) && /\/usr\/bin\/git/.test(error.message));
    assert.throws(() => resolveGitBinary({}, 'win32', () => false), /set WINSHIFT_GIT/);
  });

  test('PATH is never consulted', () => {
    const asked: string[] = [];
    const exists = (path: string) => (asked.push(path), path.startsWith('C:\\planted'));
    assert.throws(() => resolveGitBinary({ PATH: 'C:\\planted', Path: 'C:\\planted' }, 'win32', exists), /set WINSHIFT_GIT/);
    assert.ok(asked.every((path) => !path.startsWith('C:\\planted')), asked.join());
  });
});
