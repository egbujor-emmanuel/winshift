import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createLeakDetector, createRedactor } from '../../src/util/redact.ts';

const HOME = 'C:\\Users\\User Name';
const options = {
  home: HOME,
  tmp: `${HOME}\\AppData\\Local\\Temp`,
  realpath: (path: string): string => {
    if (path === HOME || path === `${HOME}\\AppData\\Local\\Temp`) return path;
    if (path === 'C:\\Users\\USERNA~1') return HOME;
    throw new Error(`ENOENT ${path}`);
  },
};

test('the leak detector finds every spelling, repeatedly, and nothing in redacted text', () => {
  const leaks = createLeakDetector(options);
  const redact = createRedactor(options);
  const forms = ['C:\\Users\\User Name\\x', 'C:\\Users\\USERNA~1\\x', 'C:/Users/USERNA%7E1/x', 'C:\\\\Users\\\\User Name\\\\x', 'hi User Name', 'USERNA~1'];
  for (const form of forms) {
    assert.equal(leaks(form), true, form);
    assert.equal(leaks(form), true, `${form} (second call)`);
    assert.equal(leaks(redact(form)), false, `${form} redacted`);
  }
  assert.equal(leaks('nothing here'), false);
});
