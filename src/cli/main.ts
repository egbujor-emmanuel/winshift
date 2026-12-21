export interface CliResult {
  code: number;
  stdout: string;
  stderr: string;
}

const COMMANDS: ReadonlyArray<readonly [string, string]> = [
  ['night --hours <n>', 'run the shift over patients.json and write the morning report'],
  ['resume', 'continue an interrupted shift'],
  ['report', 'rebuild the morning report from the logs'],
  ['doctor', 'check keys, tools, Windows facts and model reachability'],
];

export function usage(): string {
  const lines = ['Usage: winshift <command> [options]', '', 'Commands:'];
  for (const [name, text] of COMMANDS) {
    lines.push(`  ${name.padEnd(18)}${text}`);
  }
  lines.push('', 'Options:', '  --help            show this help');
  return `${lines.join('\n')}\n`;
}

function commandName(entry: string): string {
  return entry.split(' ')[0] ?? entry;
}

export function run(argv: readonly string[]): CliResult {
  const [first] = argv;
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
  return { code: 1, stdout: '', stderr: `winshift: '${first}' is not implemented yet\n` };
}
