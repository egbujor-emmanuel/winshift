/** Shared types for the Intake agent. */
export type PackageManager = 'npm' | 'pnpm' | 'yarn' | 'bun';
export type RunnerKind = 'vitest' | 'jest' | 'mocha' | 'ava' | 'node-test';

/** One failing test, the same shape for every reporter format. */
export interface FailureRecord {
  /** Test file relative to the project root, forward slashes; '' when the reporter does not name one. */
  file: string;
  title: string;
  message: string;
  stack?: string;
  expected?: string;
  actual?: string;
  /** The runner's `-`/`+` diff of expected against actual, when it gives one. */
  diff?: string;
}

/** What a reporter output says about the whole run. */
export interface ParsedReport {
  total: number;
  passed: number;
  failed: number;
  /** Skipped, pending and todo tests together. */
  skipped: number;
  failures: FailureRecord[];
}

/** Thrown by the parsers when the reporter output is not what its format promises. */
export class ReporterParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ReporterParseError';
  }
}

/** Upper bound on the reporter output a parser accepts (characters). */
export const MAX_REPORT_CHARS = 64 * 1024 * 1024;

export function assertReportSize(text: string, maxChars: number, format: string): void {
  if (text.length > maxChars) {
    throw new ReporterParseError(`${format} report is ${text.length} characters, over the limit of ${maxChars}`);
  }
}
