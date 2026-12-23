/** `winshift view [--date YYYY-MM-DD] [--run <dir>] [--port 4646] [--open]` and `winshift view --static <out.html>`. */
import { join, resolve } from 'node:path';
import { assertDate } from '../night/paths.ts';
import { openBrowser } from '../view/open.ts';
import { startViewServer } from '../view/server.ts';
import type { ViewServer } from '../view/server.ts';
import { writeStaticView } from '../view/static.ts';
import { redactProfile } from '../util/redact.ts';
import { latestRunDate } from './report.ts';
import type { CliResult } from './types.ts';

export interface ViewArgs {
  date?: string;
  run?: string;
  port: number;
  open: boolean;
  static?: string;
}

const VALUE_FLAGS = new Set(['--date', '--run', '--port', '--static']);
const DEFAULT_PORT = 4646;

function parsePort(text: string): number | string {
  const port = Number(text);
  return /^\d{1,5}$/.test(text) && port <= 65535 ? port : '--port must be a whole number from 0 to 65535';
}

function collect(args: readonly string[]): Map<string, string> | string {
  const found = new Map<string, string>();
  for (let i = 0; i < args.length; i += 1) {
    const flag = args[i] ?? '';
    if (flag === '--open') {
      found.set(flag, 'yes');
      continue;
    }
    if (!VALUE_FLAGS.has(flag)) return `unknown option ${JSON.stringify(flag)}`;
    const value = args[i + 1];
    if (value === undefined || value === '' || value.startsWith('--')) return `${flag} needs a value`;
    if (found.has(flag)) return `${flag} given twice`;
    found.set(flag, value);
    i += 1;
  }
  return found;
}

export function parseViewArgs(args: readonly string[]): ViewArgs | string {
  const found = collect(args);
  if (typeof found === 'string') return found;
  const date = found.get('--date');
  const run = found.get('--run');
  const out = found.get('--static');
  if (date !== undefined && run !== undefined) return 'use --date or --run, not both';
  if (out !== undefined && (found.has('--port') || found.has('--open'))) return '--static writes a file and cannot be combined with --port or --open';
  if (date !== undefined) {
    try {
      assertDate(date);
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  }
  const port = parsePort(found.get('--port') ?? String(DEFAULT_PORT));
  if (typeof port === 'string') return port;
  return { port, open: found.has('--open'), ...(date === undefined ? {} : { date }), ...(run === undefined ? {} : { run }), ...(out === undefined ? {} : { static: out }) };
}

/** Everything a test replaces. */
export interface ViewDeps {
  write?: (text: string) => void;
  /** Resolves when the server should stop; by default Ctrl+C. */
  stop?: Promise<void>;
  onListening?: (server: ViewServer) => void;
  open?: (url: string) => boolean;
  pollMs?: number;
}

async function pickRunDir(args: ViewArgs, workDir: string): Promise<string> {
  if (args.run !== undefined) return resolve(workDir, args.run);
  if (args.date !== undefined) return join(workDir, 'runs', args.date);
  const date = await latestRunDate(workDir);
  if (date === undefined) throw new Error('no night has been logged under runs/ yet: start one with `winshift night`, or pass --run <dir> or --date YYYY-MM-DD');
  return join(workDir, 'runs', date);
}

function failure(error: unknown): CliResult {
  return { code: 2, stdout: '', stderr: `winshift view: ${redactProfile(error instanceof Error ? error.message : String(error))}\n` };
}

function untilInterrupted(): Promise<void> {
  return new Promise((done) => {
    process.once('SIGINT', () => done());
    process.once('SIGTERM', () => done());
  });
}

async function serve(args: ViewArgs, runDir: string, deps: ViewDeps): Promise<CliResult> {
  const write = deps.write ?? ((text: string) => void process.stdout.write(redactProfile(text)));
  const server = await startViewServer({ runDir, port: args.port, ...(deps.pollMs === undefined ? {} : { pollMs: deps.pollMs }) });
  write(`WinShift view: ${server.url}  (watching ${redactProfile(runDir)})\n`);
  if (args.open && !(deps.open ?? openBrowser)(server.url)) write('--open only works on Windows: open the address above yourself\n');
  deps.onListening?.(server);
  await (deps.stop ?? untilInterrupted());
  await server.close();
  return { code: 0, stdout: '', stderr: '' };
}

async function writeCopy(out: string, runDir: string, workDir: string): Promise<CliResult> {
  const file = resolve(workDir, out);
  const count = await writeStaticView(join(runDir, 'events.jsonl'), file);
  if (count === 0) throw new Error(`there are no events in ${join(runDir, 'events.jsonl')}`);
  return { code: 0, stdout: redactProfile(`wrote ${file} (${count} events)\n`), stderr: '' };
}

export async function viewCommand(args: readonly string[], workDir: string = process.cwd(), deps: ViewDeps = {}): Promise<CliResult> {
  const parsed = parseViewArgs(args);
  if (typeof parsed === 'string') return failure(parsed);
  try {
    const runDir = await pickRunDir(parsed, workDir);
    return parsed.static === undefined ? await serve(parsed, runDir, deps) : await writeCopy(parsed.static, runDir, workDir);
  } catch (error) {
    return failure(error);
  }
}
