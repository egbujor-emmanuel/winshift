/** The pure helper that spells a demo folder in the judge's shell, tested without running the demo. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { shellPath } from '../../scripts/pull-the-plug.ts';

test('shellPath spells a Windows folder with $env:TEMP and backslashes', () => {
  const dir = 'C:\\Users\\someone\\AppData\\Local\\Temp\\winshift-plug-1\\work\\runs\\2026-12-23';
  assert.equal(shellPath(dir, 'C:\\Users\\someone\\AppData\\Local\\Temp', 'win32', undefined), '$env:TEMP\\winshift-plug-1\\work\\runs\\2026-12-23');
});

test('shellPath spells a POSIX folder with $TMPDIR when it is set', () => {
  assert.equal(shellPath('/var/tmp/x/winshift-plug-1/work/runs/d', '/var/tmp/x', 'linux', '/var/tmp/x'), '$TMPDIR/winshift-plug-1/work/runs/d');
});

test('shellPath falls back to /tmp when TMPDIR is unset or empty', () => {
  assert.equal(shellPath('/tmp/winshift-plug-1/work', '/tmp', 'linux', undefined), '/tmp/winshift-plug-1/work');
  assert.equal(shellPath('/tmp/winshift-plug-1/work', '/tmp', 'darwin', ''), '/tmp/winshift-plug-1/work');
});

test('shellPath returns the temp folder itself and leaves a folder outside it unchanged', () => {
  assert.equal(shellPath('C:\\Temp', 'C:\\Temp', 'win32', undefined), '$env:TEMP');
  assert.equal(shellPath('/home/me/world', '/tmp', 'linux', undefined), '/home/me/world');
  assert.equal(shellPath('D:\\world', 'C:\\Temp', 'win32', undefined), 'D:\\world');
});
