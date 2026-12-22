/** Hash files and write `EXPORT.md`, the manifest that lets anyone holding the originals check the redaction. */
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join, sep } from 'node:path';

export const MANIFEST_NAME = 'EXPORT.md';

export interface ManifestEntry {
  /** Path relative to the run folder. */
  file: string;
  originalSha256: string;
  exportedSha256: string;
}

export async function sha256File(path: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

function manifestText(date: string, entries: readonly ManifestEntry[]): string {
  const rows = entries.map((entry) => `| ${entry.file.split(sep).join('/')} | ${entry.originalSha256} | ${entry.exportedSha256} |`);
  return [
    `# Redacted export of runs/${date}`,
    '',
    `This folder is a redacted copy of \`runs/${date}/\`, made by \`winshift export\`.`,
    '',
    '## What was replaced',
    '',
    '- `<HOME>` replaces the profile directory and the profile folder name, in every spelling: long, 8.3 short, either separator, doubled backslashes and URL-encoded.',
    '- `<TMP>` replaces the temp directory in every spelling.',
    '- Nothing else changed. Binary files are copied byte for byte.',
    '',
    `Files: ${entries.length}`,
    '',
    'Hashes are SHA-256 of each file. A file the redaction did not touch has the same hash on both sides.',
    '',
    '| File | Original SHA-256 | Exported SHA-256 |',
    '| --- | --- | --- |',
    ...rows,
    '',
  ].join('\n');
}

export async function writeManifest(dir: string, date: string, entries: readonly ManifestEntry[]): Promise<void> {
  await writeFile(join(dir, MANIFEST_NAME), manifestText(date, entries), 'utf8');
}
