/** Copy a run folder file by file: text goes through the redactor line by line, binary files are copied unchanged. */
import { createWriteStream } from 'node:fs';
import { copyFile, mkdir, readdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { compareCodeUnits } from '../util/compare.ts';
import type { Redactor } from '../util/redact.ts';
import { isTextFile } from './classify.ts';
import { readLines } from './lines.ts';

async function* redactedLines(path: string, redactor: Redactor): AsyncGenerator<string> {
  for await (const line of readLines(path, 'utf8')) yield redactor(line);
}

export async function copyRedacted(source: string, target: string, redactor: Redactor): Promise<void> {
  await mkdir(dirname(target), { recursive: true });
  if (await isTextFile(source)) {
    await pipeline(Readable.from(redactedLines(source, redactor)), createWriteStream(target));
  } else {
    await copyFile(source, target);
  }
}

/** Every regular file under `root`, as paths relative to it, in a stable order. Anything else (links, devices) is an error. */
export async function listFiles(root: string, relative = ''): Promise<string[]> {
  const entries = await readdir(join(root, relative), { withFileTypes: true });
  const found: string[] = [];
  for (const entry of entries.sort((a, b) => compareCodeUnits(a.name, b.name))) {
    const child = join(relative, entry.name);
    if (entry.isDirectory()) found.push(...(await listFiles(root, child)));
    else if (entry.isFile()) found.push(child);
    else throw new Error(`cannot export ${child}: it is not a regular file or folder`);
  }
  return found;
}
