/** `winshift report [--date YYYY-MM-DD]`: rebuild the morning report from `events.jsonl`; the latest night when no date is given. */
import { existsSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { errorCode } from '../durable/atomic-file.ts';
import { assertDate } from '../night/paths.ts';
import { writeReport } from '../report/write.ts';
import { compareCodeUnits } from '../util/compare.ts';
import type { CliResult } from './types.ts';

export function parseReportArgs(args: readonly string[]): { date?: string } | string {
  if (args.length === 0) return {};
  const [flag, value, ...extra] = args;
  if (flag !== '--date') return `unknown option ${JSON.stringify(flag)}`;
  if (value === undefined || value.startsWith('--')) return '--date needs a value';
  if (extra.length > 0) return `unexpected argument ${JSON.stringify(extra[0])}`;
  try {
    assertDate(value);
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  return { date: value };
}

/** The newest `runs/<date>` that holds an event log. */
export async function latestRunDate(workDir: string): Promise<string | undefined> {
  try {
    const names = (await readdir(join(workDir, 'runs'))).filter((name) => /^\d{4}-\d{2}-\d{2}$/.test(name) && existsSync(join(workDir, 'runs', name, 'events.jsonl')));
    return names.sort(compareCodeUnits).at(-1);
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return undefined;
    throw error;
  }
}

function failure(error: unknown): CliResult {
  return { code: 2, stdout: '', stderr: `winshift report: ${error instanceof Error ? error.message : String(error)}\n` };
}

export async function reportCommand(args: readonly string[], workDir: string = process.cwd()): Promise<CliResult> {
  const parsed = parseReportArgs(args);
  if (typeof parsed === 'string') return failure(parsed);
  try {
    const date = parsed.date ?? (await latestRunDate(workDir));
    if (date === undefined) return failure('no night has been logged under runs/ yet');
    const files = await writeReport(join(workDir, 'runs', date), date);
    return { code: 0, stdout: `report ${date} rebuilt\n  ${files.markdown}\n  ${files.html}\n  ${files.json}\n`, stderr: '' };
  } catch (error) {
    return failure(error);
  }
}
