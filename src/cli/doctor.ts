/** `winshift doctor [--patients <file>]`: print a table of what the night needs and exit 1 when something required is missing. */
import { realHost, runChecks } from './doctor-checks.ts';
import type { Check, DoctorHost } from './doctor-checks.ts';
import type { CliResult } from './types.ts';
import { redactProfile } from '../util/redact.ts';
import type { Redactor } from '../util/redact.ts';

/** The widths come from the redacted cells, so the columns line up in what is printed. */
export function renderTable(checks: readonly Check[], redact: Redactor = redactProfile): string {
  const rows = [['Check', 'Status', 'Required', 'Detail'], ...checks.map((check) => [check.name, check.status, check.required ? 'yes' : 'no', check.detail].map((cell) => redact(cell)))];
  const widths = [0, 1, 2].map((column) => Math.max(...rows.map((row) => row[column]?.length ?? 0)));
  return `${rows.map((row) => `${row.slice(0, 3).map((cell, column) => cell.padEnd(widths[column] ?? 0)).join('  ')}  ${row[3] ?? ''}`.trimEnd()).join('\n')}\n`;
}

/** The `--patients` file, or an error message for any other argument. */
function parseArgs(args: readonly string[]): { patients?: string } | string {
  if (args.length === 0) return {};
  const [first, file] = args;
  if (first !== '--patients') return `winshift doctor: unexpected argument ${JSON.stringify(first)}\n`;
  if (args.length !== 2 || file === undefined || file === '') return 'winshift doctor: --patients needs exactly one file\n';
  return { patients: file };
}

export async function doctorCommand(args: readonly string[], host?: DoctorHost, redact: Redactor = redactProfile): Promise<CliResult> {
  const parsed = parseArgs(args);
  if (typeof parsed === 'string') return { code: 2, stdout: '', stderr: parsed };
  const checks = await runChecks(host ?? realHost(parsed.patients));
  const missing = checks.filter((check) => check.required && check.status !== 'ok');
  const summary = missing.length === 0 ? 'Everything required is in place.\n' : `Missing: ${missing.map((check) => check.name).join(', ')}\n`;
  return { code: missing.length === 0 ? 0 : 1, stdout: `${renderTable(checks, redact)}\n${summary}`, stderr: '' };
}
