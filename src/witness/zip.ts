/**
 * A minimal zip reader for one named entry, for the artifact GitHub returns. It reads the end-of-central-directory
 * record and the central directory, then inflates the entry with `node:zlib` (method 8) or copies it (method 0).
 * Sizes are bounded; zip64, encryption, multi-disk archives and entry names that escape a directory are rejected;
 * the CRC-32 is checked. Anything else wrong with the file is a `ZipError`, never a crash.
 */
import { crc32, inflateRawSync } from 'node:zlib';

export class ZipError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ZipError';
  }
}

export interface ZipLimits {
  maxZipBytes: number;
  maxEntryBytes: number;
  maxEntries: number;
}

export const DEFAULT_ZIP_LIMITS: ZipLimits = { maxZipBytes: 128 * 1024 * 1024, maxEntryBytes: 64 * 1024 * 1024, maxEntries: 10_000 };

const EOCD_SIGNATURE = 0x06054b50;
const ZIP64_LOCATOR_SIGNATURE = 0x07064b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;
const EOCD_SIZE = 22;
const CENTRAL_SIZE = 46;
const LOCAL_SIZE = 30;
const ZIP64_MARK = 0xffffffff;

interface Eocd {
  cdOffset: number;
  cdSize: number;
  total: number;
}

interface CentralEntry {
  name: string;
  method: number;
  crc: number;
  compressedSize: number;
  size: number;
  localOffset: number;
}

function findEocd(buf: Buffer): Eocd {
  if (buf.length < EOCD_SIZE) throw new ZipError(`not a zip file: ${buf.length} bytes is too small`);
  const lowest = Math.max(0, buf.length - EOCD_SIZE - 0xffff);
  for (let at = buf.length - EOCD_SIZE; at >= lowest; at--) {
    if (buf.readUInt32LE(at) !== EOCD_SIGNATURE) continue;
    if (at + EOCD_SIZE + buf.readUInt16LE(at + 20) !== buf.length) continue;
    return parseEocd(buf, at);
  }
  throw new ZipError('no end-of-central-directory record: the file is not a zip or is truncated');
}

function parseEocd(buf: Buffer, at: number): Eocd {
  if (at >= 20 && buf.readUInt32LE(at - 20) === ZIP64_LOCATOR_SIGNATURE) throw new ZipError('zip64 archives are not supported');
  const disk = buf.readUInt16LE(at + 4);
  const cdDisk = buf.readUInt16LE(at + 6);
  const onDisk = buf.readUInt16LE(at + 8);
  const total = buf.readUInt16LE(at + 10);
  const cdSize = buf.readUInt32LE(at + 12);
  const cdOffset = buf.readUInt32LE(at + 16);
  if (total === 0xffff || cdSize === ZIP64_MARK || cdOffset === ZIP64_MARK) throw new ZipError('zip64 archives are not supported');
  if (disk !== 0 || cdDisk !== 0 || onDisk !== total) throw new ZipError('multi-disk archives are not supported');
  if (cdOffset + cdSize > at) throw new ZipError('the central directory runs past its record: the zip is truncated or corrupt');
  return { cdOffset, cdSize, total };
}

/** A name that is empty, absolute, holds a NUL or a backslash, or has a `..` segment would escape a directory. */
function assertSafeName(name: string): void {
  const unsafe = name === '' || name.includes('\0') || name.includes('\\') || name.startsWith('/') || /^[A-Za-z]:/.test(name);
  if (unsafe || name.split('/').includes('..')) throw new ZipError(`unsafe entry name ${JSON.stringify(name)}`);
}

function centralEntry(buf: Buffer, at: number, end: number): { entry: CentralEntry; next: number } {
  if (at + CENTRAL_SIZE > end || buf.readUInt32LE(at) !== CENTRAL_SIGNATURE) throw new ZipError('bad central directory record');
  const flags = buf.readUInt16LE(at + 8);
  const compressedSize = buf.readUInt32LE(at + 20);
  const size = buf.readUInt32LE(at + 24);
  const localOffset = buf.readUInt32LE(at + 42);
  const nameLength = buf.readUInt16LE(at + 28);
  const next = at + CENTRAL_SIZE + nameLength + buf.readUInt16LE(at + 30) + buf.readUInt16LE(at + 32);
  if (next > end) throw new ZipError('central directory record runs past the directory');
  const name = buf.toString('utf8', at + CENTRAL_SIZE, at + CENTRAL_SIZE + nameLength);
  assertSafeName(name);
  if ((flags & 0x41) !== 0) throw new ZipError(`entry ${JSON.stringify(name)} is encrypted`);
  if (compressedSize === ZIP64_MARK || size === ZIP64_MARK || localOffset === ZIP64_MARK) throw new ZipError('zip64 archives are not supported');
  return { entry: { name, method: buf.readUInt16LE(at + 10), crc: buf.readUInt32LE(at + 16), compressedSize, size, localOffset }, next };
}

function findEntry(buf: Buffer, eocd: Eocd, name: string, limits: ZipLimits): CentralEntry {
  if (eocd.total > limits.maxEntries) throw new ZipError(`${eocd.total} entries is over the limit of ${limits.maxEntries}`);
  const end = eocd.cdOffset + eocd.cdSize;
  let found: CentralEntry | undefined;
  let at = eocd.cdOffset;
  for (let i = 0; i < eocd.total; i++) {
    const { entry, next } = centralEntry(buf, at, end);
    at = next;
    if (entry.name !== name) continue;
    if (found !== undefined) throw new ZipError(`entry ${JSON.stringify(name)} appears twice`);
    found = entry;
  }
  if (found === undefined) throw new ZipError(`entry ${JSON.stringify(name)} not found`);
  return found;
}

function entryData(buf: Buffer, entry: CentralEntry, cdOffset: number): Buffer {
  const at = entry.localOffset;
  if (at + LOCAL_SIZE > cdOffset || buf.readUInt32LE(at) !== LOCAL_SIGNATURE) throw new ZipError('bad local file header');
  const start = at + LOCAL_SIZE + buf.readUInt16LE(at + 26) + buf.readUInt16LE(at + 28);
  const end = start + entry.compressedSize;
  if (end > cdOffset) throw new ZipError('entry data runs past the central directory: the zip is truncated or corrupt');
  return buf.subarray(start, end);
}

function decode(entry: CentralEntry, data: Buffer): Buffer {
  if (entry.method === 0) {
    if (entry.compressedSize !== entry.size) throw new ZipError('stored entry has two different sizes');
    return Buffer.from(data);
  }
  if (entry.method !== 8) throw new ZipError(`unsupported compression method ${entry.method}`);
  try {
    return inflateRawSync(data, { maxOutputLength: Math.max(entry.size, 1) });
  } catch (error) {
    throw new ZipError(`corrupt deflate data: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** The bytes of the entry `name`. Throws `ZipError` on anything that is not a well-formed, bounded, intact entry. */
export function readZipEntry(zip: Uint8Array, name: string, limits: ZipLimits = DEFAULT_ZIP_LIMITS): Buffer {
  assertSafeName(name);
  if (zip.byteLength > limits.maxZipBytes) throw new ZipError(`zip is ${zip.byteLength} bytes, over the limit of ${limits.maxZipBytes}`);
  const buf = Buffer.from(zip.buffer, zip.byteOffset, zip.byteLength);
  const eocd = findEocd(buf);
  const entry = findEntry(buf, eocd, name, limits);
  if (name.endsWith('/')) throw new ZipError(`${JSON.stringify(name)} is a directory`);
  if (entry.size > limits.maxEntryBytes || entry.compressedSize > limits.maxEntryBytes) {
    throw new ZipError(`entry ${JSON.stringify(name)} is over the limit of ${limits.maxEntryBytes} bytes`);
  }
  const bytes = decode(entry, entryData(buf, entry, eocd.cdOffset));
  if (bytes.length !== entry.size) throw new ZipError(`entry ${JSON.stringify(name)} inflated to ${bytes.length} bytes, expected ${entry.size}`);
  if (crc32(bytes) !== entry.crc) throw new ZipError(`CRC-32 mismatch for entry ${JSON.stringify(name)}`);
  return bytes;
}
