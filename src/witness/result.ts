/**
 * The file `witness-run` writes and the Witness reads back from the artifact. It is the IntakeResult as JSON, or a
 * `witness-error` when `witness-run` itself failed. The text comes from another machine, so it is validated.
 */
import type { IntakeResult } from '../intake/run.ts';

export type WitnessFile = IntakeResult | { status: 'witness-error'; detail: string };

export type ParsedWitnessFile = { ok: true; value: WitnessFile } | { ok: false; detail: string };

const STATUSES = new Set(['completed', 'unsupported', 'timeout', 'output-too-large', 'crashed', 'witness-error']);

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isCount(value: unknown): boolean {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function checkFailures(failures: unknown): string | undefined {
  if (!Array.isArray(failures)) return 'failures is not an array';
  for (const [index, failure] of failures.entries()) {
    if (!isObject(failure) || typeof failure.file !== 'string' || typeof failure.title !== 'string' || typeof failure.message !== 'string') {
      return `failures[${index}] needs string file, title and message`;
    }
  }
  return undefined;
}

function checkCompleted(value: Record<string, unknown>): string | undefined {
  const totals = value.totals;
  if (!isObject(totals) || !['total', 'passed', 'failed', 'skipped'].every((key) => isCount(totals[key]))) return 'totals needs the counts total, passed, failed and skipped';
  if (typeof value.runner !== 'string') return 'runner is not a string';
  return checkFailures(value.failures);
}

/** Parse and check the witness file's text. */
export function parseWitnessFile(text: string): ParsedWitnessFile {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    return { ok: false, detail: `witness file is not valid JSON: ${error instanceof Error ? error.message : String(error)}` };
  }
  if (!isObject(value) || typeof value.status !== 'string' || !STATUSES.has(value.status)) {
    return { ok: false, detail: 'witness file has no known status' };
  }
  const problem = value.status === 'completed' ? checkCompleted(value) : undefined;
  if (problem !== undefined) return { ok: false, detail: `witness file is not a completed intake result: ${problem}` };
  return { ok: true, value: value as unknown as WitnessFile };
}
