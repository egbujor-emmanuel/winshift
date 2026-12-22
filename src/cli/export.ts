/** `winshift export --date YYYY-MM-DD --out <dir>`: copy a night's run folder with the profile and temp paths redacted. */
import { assertDate } from '../night/paths.ts';
import { exportRun } from '../export/run-export.ts';
import { redactProfile } from '../util/redact.ts';
import type { Redactor, RedactorOptions } from '../util/redact.ts';
import type { CliResult } from './types.ts';

export interface ExportArgs {
  date: string;
  out: string;
}

export function parseExportArgs(args: readonly string[]): ExportArgs | string {
  const values = new Map<string, string>();
  for (let i = 0; i < args.length; i += 2) {
    const flag = args[i] ?? '';
    const value = args[i + 1];
    if (flag !== '--date' && flag !== '--out') return `unknown option ${JSON.stringify(flag)}`;
    if (value === undefined || value.startsWith('--')) return `${flag} needs a value`;
    if (values.has(flag)) return `${flag} given twice`;
    values.set(flag, value);
  }
  const date = values.get('--date');
  const out = values.get('--out');
  if (date === undefined || out === undefined) return '--date YYYY-MM-DD and --out <dir> are required';
  try {
    assertDate(date);
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  return { date, out };
}

export interface ExportDeps {
  redaction?: RedactorOptions;
  redactor?: Redactor;
}

function failure(error: unknown): CliResult {
  const message = error instanceof Error ? error.message : String(error);
  return { code: 2, stdout: '', stderr: `winshift export: ${redactProfile(message)}\n` };
}

export async function exportCommand(args: readonly string[], workDir: string = process.cwd(), deps: ExportDeps = {}): Promise<CliResult> {
  const parsed = parseExportArgs(args);
  if (typeof parsed === 'string') return failure(parsed);
  try {
    const result = await exportRun({ workDir, date: parsed.date, out: parsed.out, ...deps });
    const stdout = `exported ${result.files} files from runs/${parsed.date} to ${result.out}\n`;
    return { code: 0, stdout: redactProfile(stdout), stderr: '' };
  } catch (error) {
    return failure(error);
  }
}
