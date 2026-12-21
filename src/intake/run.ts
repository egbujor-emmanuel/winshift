/**
 * `runIntake`: detect how a project runs its tests, run them, parse the
 * reporter output and classify every failure. A runner that crashes, hangs or
 * prints something unparseable is a typed result, not a thrown error. The raw
 * output goes to the run directory so every result traces back to evidence.
 */
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { classifyFailure } from '../classify/rules.ts';
import type { Classification } from '../classify/rules.ts';
import { buildCommand, validateOptions } from './command.ts';
import type { CommandOptions, RunnerCommand } from './command.ts';
import { detectProject } from './detect.ts';
import type { UnsupportedReason } from './detect.ts';
import { runCommand } from './exec.ts';
import type { ExecOutcome } from './exec.ts';
import { parseJestJson } from './parse/jest-json.ts';
import { parseMochaJson } from './parse/mocha-json.ts';
import { parseTap } from './parse/tap.ts';
import { ReporterParseError } from './types.ts';
import type { FailureRecord, PackageManager, ParsedReport, RunnerKind } from './types.ts';

export type IntakeOptions = CommandOptions;

export interface ClassifiedFailure extends FailureRecord {
  classification: Classification;
}

export interface Totals {
  total: number;
  passed: number;
  failed: number;
  skipped: number;
}

/** Paths of the raw output, relative to nothing: absolute. */
export interface Evidence {
  stdoutPath: string;
  stderrPath: string;
  reportPath?: string;
}

export type CrashReason = 'spawn-failed' | 'killed' | 'no-report' | 'unparseable-report' | 'exited-without-failures';

export type IntakeResult =
  | { status: 'unsupported'; reason: UnsupportedReason | 'runner-not-installed' | 'invalid-runner-package' | 'runner-not-supported'; detail: string }
  | { status: 'timeout'; runner: RunnerKind; timeoutMs: number; evidence: Evidence }
  | { status: 'output-too-large'; runner: RunnerKind; maxOutputBytes: number; evidence: Evidence }
  | { status: 'crashed'; runner: RunnerKind; reason: CrashReason; detail: string; exitCode: number | null; evidence?: Evidence }
  | {
      status: 'completed';
      runner: RunnerKind;
      packageManager: PackageManager;
      exitCode: number;
      durationMs: number;
      totals: Totals;
      failures: ClassifiedFailure[];
      evidence: Evidence;
    };

function requireString(name: string, value: unknown): string {
  if (typeof value !== 'string' || value === '') throw new TypeError(`runIntake: '${name}' must be a non-empty string`);
  return value;
}

async function writeEvidence(command: RunnerCommand, runDir: string, outcome: Exclude<ExecOutcome, { kind: 'spawn-failed' }>): Promise<Evidence> {
  const stdoutPath = join(runDir, 'stdout.txt');
  const stderrPath = join(runDir, 'stderr.txt');
  await writeFile(stdoutPath, outcome.stdout);
  await writeFile(stderrPath, outcome.stderr);
  const evidence: Evidence = { stdoutPath, stderrPath };
  if (command.report.kind === 'stdout') {
    evidence.reportPath = join(runDir, 'reporter.tap');
    await writeFile(evidence.reportPath, outcome.stdout);
  } else evidence.reportPath = command.report.path;
  return evidence;
}

async function readReport(command: RunnerCommand, outcome: { stdout: string }): Promise<string | undefined> {
  if (command.report.kind === 'stdout') return outcome.stdout === '' ? undefined : outcome.stdout;
  try {
    const { size } = await stat(command.report.path);
    if (size > command.maxOutputBytes) throw new ReporterParseError(`reporter file is ${size} bytes, over the limit of ${command.maxOutputBytes}`);
    return await readFile(command.report.path, 'utf8');
  } catch (error) {
    if (error instanceof ReporterParseError) throw error;
    return undefined;
  }
}

function parse(command: RunnerCommand, text: string): ParsedReport {
  if (command.report.format === 'tap') return parseTap(text, command.cwd);
  return command.runner === 'mocha' ? parseMochaJson(text, command.cwd) : parseJestJson(text, command.cwd);
}

function classify(failures: FailureRecord[]): ClassifiedFailure[] {
  return failures.map((failure) => ({ ...failure, classification: classifyFailure(failure) }));
}

async function finish(
  command: RunnerCommand,
  runDir: string,
  packageManager: PackageManager,
  outcome: Extract<ExecOutcome, { kind: 'exited' | 'killed' }>,
): Promise<IntakeResult> {
  const evidence = await writeEvidence(command, runDir, outcome);
  const runner = command.runner;
  const crashed = (reason: CrashReason, detail: string): IntakeResult => ({ status: 'crashed', runner, reason, detail, exitCode: outcome.exitCode, evidence });
  if (outcome.kind === 'killed') return crashed('killed', `the runner was killed by a signal; stderr: ${outcome.stderr.slice(-500)}`);
  const exitCode = outcome.exitCode;
  let report: ParsedReport;
  try {
    const text = await readReport(command, outcome);
    if (text === undefined) return crashed('no-report', `exit code ${exitCode} and no reporter output; stderr: ${outcome.stderr.slice(-500)}`);
    report = parse(command, text);
  } catch (error) {
    if (!(error instanceof ReporterParseError)) throw error;
    return crashed('unparseable-report', error.message);
  }
  if (exitCode !== 0 && report.failed === 0 && report.failures.length === 0) {
    return crashed('exited-without-failures', `exit code ${exitCode} but the report lists no failing test; stderr: ${outcome.stderr.slice(-500)}`);
  }
  const { failures, ...totals } = report;
  return { status: 'completed', runner, packageManager, exitCode, durationMs: outcome.durationMs, totals, failures: classify(failures), evidence };
}

export async function runIntake(projectDir: string, runDir: string, options: IntakeOptions): Promise<IntakeResult> {
  const project = resolve(requireString('projectDir', projectDir));
  const run = resolve(requireString('runDir', runDir));
  validateOptions(options);
  const detected = await detectProject(project);
  if (!detected.supported) return { status: 'unsupported', reason: detected.reason, detail: detected.detail };
  const built = await buildCommand(detected, project, run, options);
  if (!built.ok) return { status: 'unsupported', reason: built.reason, detail: built.detail };
  await mkdir(run, { recursive: true });
  const outcome = await runCommand(built.command);
  const runner = detected.runner;
  if (outcome.kind === 'spawn-failed') return { status: 'crashed', runner, reason: 'spawn-failed', detail: outcome.detail, exitCode: null };
  if (outcome.kind === 'timeout') {
    return { status: 'timeout', runner, timeoutMs: options.timeoutMs, evidence: await writeEvidence(built.command, run, outcome) };
  }
  if (outcome.kind === 'output-too-large') {
    return { status: 'output-too-large', runner, maxOutputBytes: options.maxOutputBytes, evidence: await writeEvidence(built.command, run, outcome) };
  }
  return finish(built.command, run, detected.packageManager, outcome);
}
