/** Stream a file as lines without loading it whole. Each line keeps its own terminator, so joining them rebuilds the text. */
import { createReadStream } from 'node:fs';

export type LineEncoding = 'utf8' | 'latin1';

const CHUNK_BYTES = 1 << 20;

export async function* readLines(path: string, encoding: LineEncoding): AsyncGenerator<string> {
  let pending = '';
  for await (const chunk of createReadStream(path, { encoding, highWaterMark: CHUNK_BYTES })) {
    const parts = (pending + String(chunk)).split('\n');
    pending = parts.pop() ?? '';
    for (const part of parts) yield `${part}\n`;
  }
  if (pending !== '') yield pending;
}
