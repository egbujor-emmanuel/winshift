/** Rebuild the morning report (`report.md`, `report.html`, `report.json`) from `events.jsonl` alone. */
import { join } from 'node:path';
import { writeFileAtomic, writeJsonAtomic } from '../durable/atomic-file.ts';
import { redactDeep, redactProfile } from '../util/redact.ts';
import { renderHtml } from './html.ts';
import { renderMarkdown } from './markdown.ts';
import { buildMinimalReport, readEvents } from './minimal.ts';

export interface ReportFiles {
  json: string;
  markdown: string;
  html: string;
}

export async function writeReport(runDir: string, date: string): Promise<ReportFiles> {
  const report = buildMinimalReport(date, await readEvents(join(runDir, 'events.jsonl')));
  const files = { json: join(runDir, 'report.json'), markdown: join(runDir, 'report.md'), html: join(runDir, 'report.html') };
  await writeJsonAtomic(files.json, redactDeep(report));
  await writeFileAtomic(files.markdown, redactProfile(renderMarkdown(report)));
  await writeFileAtomic(files.html, redactProfile(renderHtml(report)));
  return files;
}
