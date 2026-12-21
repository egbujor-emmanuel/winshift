/**
 * `winshift witness-run --project <dir> --out <file>`: what the witness workflow runs on Linux. It runs `runIntake`
 * and writes the result as JSON. It never throws: a failed intake is a result, and so is a failure of this command
 * itself (a `witness-error` file), so the workflow can always upload something.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { runIntake } from '../intake/run.ts';
import type { WitnessFile } from '../witness/result.ts';
import type { CliResult } from './types.ts';

export interface WitnessRunArgs {
  project: string;
  out: string;
}

const INTAKE_OPTIONS = { timeoutMs: 30 * 60_000, maxOutputBytes: 64 * 1024 * 1024 };

export function parseWitnessRunArgs(args: readonly string[]): WitnessRunArgs | string {
  const found = new Map<string, string>();
  for (let i = 0; i < args.length; i += 2) {
    const flag = args[i];
    const value = args[i + 1];
    if (flag !== '--project' && flag !== '--out') return `unknown option ${JSON.stringify(flag)}`;
    if (value === undefined || value === '' || value.startsWith('--')) return `${flag} needs a value`;
    if (found.has(flag)) return `${flag} given twice`;
    found.set(flag, value);
  }
  const project = found.get('--project');
  const out = found.get('--out');
  if (project === undefined || out === undefined) return 'both --project <dir> and --out <file> are required';
  return { project, out };
}

async function intake(project: string, runDir: string): Promise<WitnessFile> {
  try {
    return await runIntake(project, runDir, INTAKE_OPTIONS);
  } catch (error) {
    return { status: 'witness-error', detail: `witness-run failed: ${error instanceof Error ? error.message : String(error)}` };
  }
}

export async function witnessRun(args: readonly string[]): Promise<CliResult> {
  const parsed = parseWitnessRunArgs(args);
  if (typeof parsed === 'string') return { code: 2, stdout: '', stderr: `winshift witness-run: ${parsed}\n` };
  const out = resolve(parsed.out);
  const result = await intake(resolve(parsed.project), join(dirname(out), 'witness-evidence'));
  try {
    await mkdir(dirname(out), { recursive: true });
    await writeFile(out, `${JSON.stringify(result, null, 2)}\n`);
  } catch (error) {
    return { code: 1, stdout: '', stderr: `winshift witness-run: cannot write ${out}: ${error instanceof Error ? error.message : String(error)}\n` };
  }
  return { code: 0, stdout: `witness-run: ${result.status} -> ${out}\n`, stderr: '' };
}
