import assert from 'node:assert/strict';
import { homedir, tmpdir } from 'node:os';
import { describe, test } from 'node:test';
import { createRedactor, redactDeep, redactProfile } from '../../src/util/redact.ts';

const HOME = 'C:\\Users\\User Name';
const TMP = `${HOME}\\AppData\\Local\\Temp`;
const realpath = (path: string): string => {
  if (path === HOME || path === TMP) return path;
  if (path === 'C:\\Users\\USERNA~1') return HOME;
  throw new Error(`ENOENT ${path}`);
};
const redact = createRedactor({ home: HOME, tmp: TMP, realpath });

describe('createRedactor', () => {
  test('the long, short and URL-encoded profile become <HOME>', () => {
    assert.equal(redact('at C:\\Users\\User Name\\proj\\a.js'), 'at <HOME>\\proj\\a.js');
    assert.equal(redact('at C:/Users/User Name/proj'), 'at <HOME>/proj');
    assert.equal(redact('C:\\\\Users\\\\User Name\\\\proj'), '<HOME>\\\\proj', 'doubled backslashes, as in JSON');
    assert.equal(redact('C:\\Users\\USERNA~1\\proj'), '<HOME>\\proj');
    assert.equal(redact('file:///C:/Users/USERNA%7E1/proj'), 'file:///<HOME>/proj');
    assert.equal(redact('file:///C:/Users/User%20Name/proj'), 'file:///<HOME>/proj');
    assert.equal(redact('c:\\users\\user name\\x'), '<HOME>\\x', 'Windows paths ignore case');
  });

  test('the bare profile folder name, long or short, becomes <HOME>', () => {
    assert.equal(redact('USERNA~1'), '<HOME>');
    assert.equal(redact('USERNA%7E1'), '<HOME>');
    assert.equal(redact('hello User Name!'), 'hello <HOME>!');
    assert.equal(redact('User Names are kept'), 'User Names are kept', 'only whole names');
  });

  test('the temp directory becomes <TMP>, in the short form as well, and wins over the profile', () => {
    assert.equal(redact(`${TMP}\\pkg-aB3dEf\\x`), '<TMP>\\pkg-aB3dEf\\x');
    assert.equal(redact('C:\\Users\\USERNA~1\\AppData\\Local\\Temp\\x'), '<TMP>\\x');
    assert.equal(redact('C:\\Users\\Other\\AppData'), 'C:\\Users\\Other\\AppData');
  });

  test('text without the profile is unchanged, and redacting twice changes nothing more', () => {
    const text = 'EBUSY: resource busy or locked, unlink C:\\work\\a.txt';
    assert.equal(redact(text), text);
    const once = redact(`x ${HOME}\\y ${TMP}`);
    assert.equal(redact(once), once);
  });

  test('a posix home and a missing realpath work', () => {
    const posix = createRedactor({ home: '/home/maroh-yoma', tmp: '/tmp', realpath: () => { throw new Error('nope'); } });
    assert.equal(posix('/home/maroh-yoma/a and /tmp/b'), '<HOME>/a and <TMP>/b');
    assert.equal(posix('/home/maroh-yomax/a'), '/home/maroh-yomax/a');
  });

  test('common names are not replaced as bare words', () => {
    const root = createRedactor({ home: '/root', tmp: '/tmp', realpath: (path) => path });
    assert.equal(root('root.json in /root/x'), 'root.json in <HOME>/x');
  });
});

describe('redactProfile and redactDeep', () => {
  test('the default redactor removes this machine\'s home directory', () => {
    assert.ok(!redactProfile(`in ${homedir()}\\x`).includes(homedir()));
    assert.ok(redactProfile(tmpdir()).startsWith('<TMP>') || tmpdir() === homedir());
  });

  test('redactDeep rewrites every string, keeps other values, and does not touch its input', () => {
    const input = { a: `${HOME}\\x`, list: [TMP, 3, null], nested: { when: new Date(0), ok: true } };
    const out = redactDeep(input, redact);
    assert.deepEqual(out.list, ['<TMP>', 3, null]);
    assert.equal(out.a, '<HOME>\\x');
    assert.ok(out.nested.when instanceof Date);
    assert.equal(input.a, `${HOME}\\x`);
  });
});
