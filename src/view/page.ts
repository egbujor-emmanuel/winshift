/** The committed, self-contained front end: `src/view/dist/index.html`. */
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

export const INDEX_FILE = fileURLToPath(new URL('./dist/index.html', import.meta.url));

export async function readIndexHtml(): Promise<string> {
  return readFile(INDEX_FILE, 'utf8');
}
