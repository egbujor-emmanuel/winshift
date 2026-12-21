import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { DEFAULT_ZIP_LIMITS, readZipEntry, ZipError } from '../../src/witness/zip.ts';
import { buildZip } from './zip-builder.ts';

const TEXT = Buffer.from(JSON.stringify({ status: 'completed', note: 'x'.repeat(500) }));

function rejects(zip: Uint8Array, pattern: RegExp, name = 'witness.json'): void {
  assert.throws(() => readZipEntry(zip, name), (error) => error instanceof ZipError && pattern.test(error.message), String(pattern));
}

describe('readZipEntry', () => {
  test('inflates a deflated entry and finds it among others', () => {
    const zip = buildZip([{ name: 'other.txt', data: Buffer.from('no') }, { name: 'witness.json', data: TEXT }]);
    assert.deepEqual(readZipEntry(zip, 'witness.json'), TEXT);
  });

  test('copies a stored entry', () => {
    assert.deepEqual(readZipEntry(buildZip([{ name: 'witness.json', data: TEXT, method: 0 }]), 'witness.json'), TEXT);
  });

  test('reads an empty entry and a zip with a comment', () => {
    const zip = buildZip([{ name: 'witness.json', data: Buffer.alloc(0), method: 0 }], 'made by a test');
    assert.equal(readZipEntry(zip, 'witness.json').length, 0);
  });

  test('works on a Uint8Array view with an offset', () => {
    const zip = buildZip([{ name: 'witness.json', data: TEXT }]);
    const padded = Buffer.concat([Buffer.from('xxxx'), zip]);
    assert.deepEqual(readZipEntry(padded.subarray(4), 'witness.json'), TEXT);
  });

  test('a bad CRC-32 is rejected', () => {
    rejects(buildZip([{ name: 'witness.json', data: TEXT, crc: 0x12345678 }]), /CRC-32 mismatch/);
    rejects(buildZip([{ name: 'witness.json', data: TEXT, method: 0, crc: 1 }]), /CRC-32 mismatch/);
  });

  test('names that escape a directory are rejected, even when they are not the entry asked for', () => {
    for (const name of ['../evil.txt', 'a/../../b', '/etc/passwd', 'C:/x', 'a\\b']) {
      rejects(buildZip([{ name: 'witness.json', data: TEXT }, { name, data: Buffer.from('x') }]), /unsafe entry name/);
    }
    rejects(buildZip([{ name: 'witness.json', data: TEXT }]), /unsafe entry name/, '../witness.json');
  });

  test('a truncated file is rejected wherever it is cut', () => {
    const zip = buildZip([{ name: 'witness.json', data: TEXT }]);
    for (const length of [0, 10, 21, zip.length - 30, zip.length - 1]) rejects(zip.subarray(0, length), /zip|central|record/);
    const cutBody = Buffer.concat([zip.subarray(0, 40), zip.subarray(zip.length - 120)]);
    assert.throws(() => readZipEntry(cutBody, 'witness.json'), ZipError);
  });

  test('a missing entry, a duplicated entry and a directory are rejected', () => {
    rejects(buildZip([{ name: 'a.txt', data: TEXT }]), /not found/);
    rejects(buildZip([{ name: 'witness.json', data: TEXT }, { name: 'witness.json', data: TEXT }]), /appears twice/);
    rejects(buildZip([{ name: 'dir/', data: Buffer.alloc(0), method: 0 }]), /is a directory/, 'dir/');
  });

  test('encryption, unknown compression methods and zip64 are rejected', () => {
    rejects(buildZip([{ name: 'witness.json', data: TEXT, flags: 1 }]), /encrypted/);
    rejects(buildZip([{ name: 'witness.json', data: TEXT, method: 9 }]), /unsupported compression method 9/);
    const zip = buildZip([{ name: 'witness.json', data: TEXT }]);
    const marked = Buffer.from(zip);
    marked.writeUInt16LE(0xffff, marked.length - 22 + 10);
    rejects(marked, /zip64/);
    const locator = Buffer.alloc(20);
    locator.writeUInt32LE(0x07064b50, 0);
    rejects(Buffer.concat([zip.subarray(0, zip.length - 22), locator, zip.subarray(zip.length - 22)]), /zip64/);
    const sized = Buffer.from(zip);
    sized.writeUInt32LE(0xffffffff, zip.length - 22 - 46 - 'witness.json'.length + 24);
    rejects(sized, /zip64/);
  });

  test('multi-disk archives are rejected', () => {
    const zip = Buffer.from(buildZip([{ name: 'witness.json', data: TEXT }]));
    zip.writeUInt16LE(1, zip.length - 22 + 4);
    rejects(zip, /multi-disk/);
  });

  test('sizes are bounded, and a deflate bomb is stopped at the declared size', () => {
    const zip = buildZip([{ name: 'witness.json', data: TEXT }]);
    assert.throws(() => readZipEntry(zip, 'witness.json', { ...DEFAULT_ZIP_LIMITS, maxEntryBytes: 10 }), /over the limit/);
    assert.throws(() => readZipEntry(zip, 'witness.json', { ...DEFAULT_ZIP_LIMITS, maxZipBytes: 10 }), /over the limit/);
    assert.throws(() => readZipEntry(zip, 'witness.json', { ...DEFAULT_ZIP_LIMITS, maxEntries: 0 }), /entries is over the limit/);
    const bomb = buildZip([{ name: 'witness.json', data: Buffer.alloc(1_000_000, 97), size: 10 }]);
    rejects(bomb, /corrupt deflate data/);
    rejects(buildZip([{ name: 'witness.json', data: TEXT, size: TEXT.length + 5 }]), /inflated to/);
  });

  test('garbage that is not deflate data is a ZipError', () => {
    rejects(buildZip([{ name: 'witness.json', data: Buffer.from('not deflate'), method: 8, size: 11 }]).map((byte, index) => (index > 40 && index < 50 ? 0xff : byte)), /zip|deflate|CRC|inflated/);
  });

  test('a stored entry whose sizes disagree is rejected', () => {
    rejects(buildZip([{ name: 'witness.json', data: TEXT, method: 0, size: 3 }]), /two different sizes/);
  });
});
