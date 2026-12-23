/** `winshift night --hours <n> [--patients patients.json]` and `winshift resume`. */
import { resolve } from 'node:path';
import { resumeNight, startNight } from '../night/night.ts';
import type { NightDeps, NightSummary } from '../night/night.ts';
import { loadPatients } from '../night/patients.ts';
import { redactProfile } from '../util/redact.ts';
import type { CliResult } from './types.ts';

export interface NightArgs {
  hours: number;
  patients: string;
}

export function parseNightArgs(args: readonly string[]): NightArgs | string {
  const found = new Map<string, string>();
  for (let i = 0; i < args.length; i += 2) {
    const flag = args[i];
    const value = args[i + 1];
    if (flag !== '--hours' && flag !== '--patients') return `unknown option ${JSON.stringify(flag)}`;
    if (value === undefined || value === '' || value.startsWith('--')) return `${flag} needs a value`;
    if (found.has(flag)) return `${flag} given twice`;
    found.set(flag, value);
  }
  const text = found.get('--hours');
  if (text === undefined) return '--hours <n> is required';
  const hours = Number(text);
  if (!/^\d+(\.\d+)?$/.test(text) || !Number.isFinite(hours) || hours <= 0 || hours > 24) return '--hours must be a number above 0 and at most 24';
  return { hours, patients: found.get('--patients') ?? 'patients.json' };
}

function describe(summary: NightSummary): string {
  const lines = Object.entries(summary.outcomes).map(([repo, outcome]) => `  ${repo}: ${outcome}`);
  return `night ${summary.date} done\n${lines.join('\n')}\nreport: ${summary.reportFile}\n`;
}

const WATCH_LINE = 'Watch the night: winshift view\n';

function announce(text: string): void {
  process.stdout.write(redactProfile(text));
}

function failure(command: string, error: unknown): CliResult {
  return { code: 2, stdout: '', stderr: `winshift ${command}: ${error instanceof Error ? error.message : String(error)}\n` };
}

/** `say` prints the line that points at `winshift view`; it is printed at the start because a night runs for hours. */
export async function nightCommand(args: readonly string[], deps?: Partial<NightDeps>, say: (text: string) => void = announce): Promise<CliResult> {
  const parsed = parseNightArgs(args);
  if (typeof parsed === 'string') return failure('night', parsed);
  say(WATCH_LINE);
  try {
    const patients = await loadPatients(resolve(deps?.workDir ?? process.cwd(), parsed.patients));
    const summary = await startNight({ workDir: process.cwd(), ...deps }, parsed.hours, patients);
    return { code: 0, stdout: describe(summary), stderr: '' };
  } catch (error) {
    return failure('night', error);
  }
}

export async function resumeCommand(args: readonly string[], deps?: Partial<NightDeps>, say: (text: string) => void = announce): Promise<CliResult> {
  if (args.length > 0) return failure('resume', `unexpected argument ${JSON.stringify(args[0])}`);
  say(WATCH_LINE);
  try {
    return { code: 0, stdout: describe(await resumeNight({ workDir: process.cwd(), ...deps })), stderr: '' };
  } catch (error) {
    return failure('resume', error);
  }
}
