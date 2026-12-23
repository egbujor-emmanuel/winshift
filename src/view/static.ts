/** A static copy of a night: the board page with the run's events embedded, so it replays with no server. */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { errorCode } from '../durable/atomic-file.ts';
import { readIndexHtml } from './page.ts';
import type { ViewEvent } from './state.js';

/** The event records of an events.jsonl text; a line that is not a JSON object with a string `kind` is left out. */
export function parseEvents(source: string): ViewEvent[] {
  const events: ViewEvent[] = [];
  for (const line of source.split('\n')) {
    if (line.trim() === '') continue;
    try {
      const value: unknown = JSON.parse(line);
      if (typeof value === 'object' && value !== null && 'kind' in value && typeof value.kind === 'string') events.push(value as ViewEvent);
    } catch {
      // a half-written line, or text that is not an event: not part of the night
    }
  }
  return events;
}

/** Insert the events as JSON right before `</head>`; every `<` is escaped so no event text can close the script tag. */
export function embedEvents(html: string, events: readonly unknown[]): string {
  const json = JSON.stringify(events).replaceAll('<', '\\u003c');
  const block = `<script type="application/json" id="winshift-events">${json}</script>\n`;
  const at = html.indexOf('</head>');
  if (at < 0) throw new Error('the board page has no </head> to put the events before');
  return `${html.slice(0, at)}${block}${html.slice(at)}`;
}

/** Write `outFile` from `eventsFile`. Returns the number of events embedded; with none (or no file) nothing is written. */
export async function writeStaticView(eventsFile: string, outFile: string): Promise<number> {
  let source: string;
  try {
    source = await readFile(eventsFile, 'utf8');
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return 0;
    throw error;
  }
  const events = parseEvents(source);
  if (events.length === 0) return 0;
  await mkdir(dirname(outFile), { recursive: true });
  await writeFile(outFile, embedEvents(await readIndexHtml(), events), 'utf8');
  return events.length;
}
