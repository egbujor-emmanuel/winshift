/** Scan an exported folder for any spelling of the profile or temp directory. The first hit fails, shown redacted only. */
import { join } from 'node:path';
import type { Redactor } from '../util/redact.ts';
import { isTextFile } from './classify.ts';
import { readLines } from './lines.ts';

const SHOWN_CHARS = 200;

export interface Scanner {
  /** True when the text still holds a profile or temp form. */
  leaks: (text: string) => boolean;
  /** The text with every form replaced, safe to print. */
  redact: Redactor;
}

/** Drop the trailing CR and LF characters with a scan from the end: linear, no backtracking. */
export function trimLineEnd(value: string): string {
  let end = value.length;
  while (end > 0 && (value[end - 1] === '\r' || value[end - 1] === '\n')) end -= 1;
  return value.slice(0, end);
}

function shown(line: string, redact: Redactor): string {
  const clean = trimLineEnd(redact(line));
  return clean.length > SHOWN_CHARS ? `${clean.slice(0, SHOWN_CHARS)}...` : clean;
}

async function scanFile(dir: string, file: string, scanner: Scanner): Promise<string | undefined> {
  const text = await isTextFile(join(dir, file));
  let number = 0;
  for await (const line of readLines(join(dir, file), text ? 'utf8' : 'latin1')) {
    number += 1;
    if (!scanner.leaks(line)) continue;
    const where = `${file.split(/[\\/]/).join('/')}:${number}`;
    return text ? `${where}: ${shown(line, scanner.redact)}` : `${where}: a profile form is in the bytes of this binary file`;
  }
  return undefined;
}

/** Throws on the first file that still holds a profile form. */
export async function verifyClean(dir: string, files: readonly string[], scanner: Scanner): Promise<void> {
  for (const file of files) {
    const hit = await scanFile(dir, file, scanner);
    if (hit !== undefined) throw new Error(`export is not clean, ${hit}`);
  }
}
