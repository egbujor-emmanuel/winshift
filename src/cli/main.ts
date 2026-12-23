import type { CliResult } from './types.ts';
import { doctorCommand } from './doctor.ts';
import { exportCommand } from './export.ts';
import { nightCommand, resumeCommand } from './night.ts';
import { reportCommand } from './report.ts';
import { viewCommand } from './view.ts';
import { witnessRun } from './witness-run.ts';
import { redactProfile } from '../util/redact.ts';
import type { Redactor } from '../util/redact.ts';

export type { CliResult } from './types.ts';

const COMMANDS: ReadonlyArray<readonly [string, string]> = [
  ['night --hours <n> [--patients <file>]', 'run the shift over patients.json and write the morning report'],
  ['resume', 'continue an interrupted shift'],
  ['report [--date YYYY-MM-DD]', 'rebuild the morning report from the logs'],
  ['export --date YYYY-MM-DD --out <dir>', 'copy a night\'s run folder to <dir> with the profile and temp paths redacted'],
  ['view [--date YYYY-MM-DD] [--run <dir>] [--port 4646] [--open]', 'show the night as a live board (or replay a finished one) at http://127.0.0.1:<port>/'],
  ['view --static <out.html> [--date YYYY-MM-DD] [--run <dir>]', 'write a single-file replay of a night that needs no server'],
  ['doctor [--patients <file>]', 'check Node, git, package managers, Tirion, GITHUB_TOKEN, Windows facts and each patient\'s SonarQube project and SONAR_TOKEN secret'],
  ['witness-run --project <dir> [--package-dir <rel>] --out <file>', 'run the tests here and write the result as JSON (run by the Witness on Linux)'],
];

export function usage(): string {
  const width = Math.max(...COMMANDS.map(([name]) => name.length)) + 2;
  const lines = ['Usage: winshift <command> [options]', '', 'Commands:'];
  for (const [name, text] of COMMANDS) {
    lines.push(`  ${name.padEnd(width)}${text}`);
  }
  lines.push('', 'Options:', '  --help            show this help');
  return `${lines.join('\n')}\n`;
}

function commandName(entry: string): string {
  return entry.split(' ')[0] ?? entry;
}

/** Run a command and keep the profile and temp directories out of everything it prints. */
export async function run(argv: readonly string[], redact: Redactor = redactProfile): Promise<CliResult> {
  const result = await dispatch(argv);
  return { ...result, stdout: redact(result.stdout), stderr: redact(result.stderr) };
}

async function dispatch(argv: readonly string[]): Promise<CliResult> {
  const [first, ...rest] = argv;
  if (first === '--help' || first === '-h') {
    return { code: 0, stdout: usage(), stderr: '' };
  }
  if (first === undefined) {
    return { code: 2, stdout: '', stderr: usage() };
  }
  const known = COMMANDS.some(([name]) => commandName(name) === first);
  if (!known) {
    return { code: 2, stdout: '', stderr: `winshift: unknown command '${first}'\n\n${usage()}` };
  }
  if (first === 'witness-run') return witnessRun(rest);
  if (first === 'night') return nightCommand(rest);
  if (first === 'resume') return resumeCommand(rest);
  if (first === 'report') return reportCommand(rest);
  if (first === 'export') return exportCommand(rest);
  if (first === 'view') return viewCommand(rest);
  if (first === 'doctor') return doctorCommand(rest);
  return { code: 1, stdout: '', stderr: `winshift: '${first}' is not implemented yet\n` };
}
