/** `winshift doctor`: print a table of what the night needs and exit 1 when something required is missing. */
import { realHost, runChecks } from './doctor-checks.ts';
import type { Check, DoctorHost } from './doctor-checks.ts';
import type { CliResult } from './types.ts';

export function renderTable(checks: readonly Check[]): string {
  const rows = [['Check', 'Status', 'Required', 'Detail'], ...checks.map((check) => [check.name, check.status, check.required ? 'yes' : 'no', check.detail])];
  const widths = [0, 1, 2].map((column) => Math.max(...rows.map((row) => row[column]?.length ?? 0)));
  return `${rows.map((row) => `${row.slice(0, 3).map((cell, column) => cell.padEnd(widths[column] ?? 0)).join('  ')}  ${row[3] ?? ''}`.trimEnd()).join('\n')}\n`;
}

export async function doctorCommand(args: readonly string[], host: DoctorHost = realHost()): Promise<CliResult> {
  if (args.length > 0) return { code: 2, stdout: '', stderr: `winshift doctor: unexpected argument ${JSON.stringify(args[0])}\n` };
  const checks = await runChecks(host);
  const missing = checks.filter((check) => check.required && check.status !== 'ok');
  const summary = missing.length === 0 ? 'Everything required is in place.\n' : `Missing: ${missing.map((check) => check.name).join(', ')}\n`;
  return { code: missing.length === 0 ? 0 : 1, stdout: `${renderTable(checks)}\n${summary}`, stderr: '' };
}
