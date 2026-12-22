/** Decide whether a file is text (redacted line by line) or binary (copied byte for byte). */
import { open } from 'node:fs/promises';
import { extname } from 'node:path';

const TEXT_EXTENSIONS = new Set(['.json', '.jsonl', '.txt', '.log', '.md', '.html', '.xml', '.tap']);
const SNIFF_BYTES = 8 * 1024;

export async function isTextFile(path: string): Promise<boolean> {
  if (TEXT_EXTENSIONS.has(extname(path).toLowerCase())) return true;
  const handle = await open(path, 'r');
  try {
    const buffer = Buffer.alloc(SNIFF_BYTES);
    const { bytesRead } = await handle.read(buffer, 0, SNIFF_BYTES, 0);
    return !buffer.subarray(0, bytesRead).includes(0);
  } finally {
    await handle.close();
  }
}
