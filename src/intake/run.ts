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
import { fillSoleFile } from './ava-files.ts';
import { buildCommand, validateOptions } from './command.ts';
import type { CommandOptions, RunnerCommand } from './command.ts';
import { detectProject } from './detect.ts';
import type { UnsupportedReason } from './detect.ts';
import { runCommand } from './exec.ts';
import { packageCwd } from './package-dir.ts';
import { readYarnrc } from './yarnrc.ts';
import type { ExecOutcome } from './exec.ts';
import { parseJestJson } from './parse/jest-json.ts';
import { parseMochaJson } from './parse/mocha-json.ts';
import { parseTap } from './parse/tap.ts';
import { parseVitestEvidence } from './parse/vitest-evidence.ts';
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
  /** The Vitest evidence reporter's file, when its report was the one used. */
  evidencePath?: string;
}

export type CrashReason = 'spawn-failed' | 'killed' | 'no-report' | 'unparseable-report' | 'exited-without-failures';

export type IntakeResult =
  | { status: 'unsupported'; reason: UnsupportedReason | 'runner-not-installed' | 'invalid-runner-package' | 'runner-not-supported' | 'pnp-not-supported'; detail: string }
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
      /** Set when the evidence reporter was requested but its file could not be used; the JSON report was read instead. */
      reporterFallback?: string;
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

/** The file's text, `undefined` when it is missing or unreadable, a ReporterParseError when over the limit. */
async function readCapped(path: string, maxBytes: number): Promise<string | undefined> {
  try {
    const { size } = await stat(path);
    if (size > maxBytes) throw new ReporterParseError(`reporter file is ${size} bytes, over the limit of ${maxBytes}`);
    return await readFile(path, 'utf8');
  } catch (error) {
    if (error instanceof ReporterParseError) throw error;
    return undefined;
  }
}

async function readReport(command: RunnerCommand, outcome: { stdout: string }): Promise<string | undefined> {
  if (command.report.kind === 'stdout') return outcome.stdout === '' ? undefined : outcome.stdout;
  return readCapped(command.report.path, command.maxOutputBytes);
}

interface Loaded {
  report: ParsedReport;
  /** Why the richer evidence report was not used, when the command asked for one. */
  fallback?: string;
  evidencePath?: string;
}

/** The richer evidence report when the runner wrote a readable one, else the plain report; `undefined` when there is neither. */
async function loadReport(command: RunnerCommand, outcome: { stdout: string }): Promise<Loaded | undefined> {
  let fallback: string | undefined;
  if (command.evidence !== undefined) {
    const { path } = command.evidence;
    try {
      const evidenceText = await readCapped(path, command.maxOutputBytes);
      if (evidenceText !== undefined) return { report: parseVitestEvidence(evidenceText, command.cwd), evidencePath: path };
      fallback = `evidence file missing or unreadable: ${path}`;
    } catch (error) {
      if (!(error instanceof ReporterParseError)) throw error;
      fallback = error.message;
    }
  }
  const text = await readReport(command, outcome);
  if (text === undefined) return undefined;
  return fallback === undefined ? { report: parse(command, text) } : { report: parse(command, text), fallback };
}

function parse(command: RunnerCommand, text: string): ParsedReport {
  if (command.report.format === 'tap') return parseTap(text, command.cwd);
  return command.runner === 'mocha' ? parseMochaJson(text, command.cwd) : parseJestJson(text, command.cwd);
}

/** AVA's TAP has no file name: fill in the project's only test file when there is exactly one. */
async function withFiles(command: RunnerCommand, failures: FailureRecord[]): Promise<FailureRecord[]> {
  return command.runner === 'ava' ? fillSoleFile(failures, command.cwd) : failures;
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
  let loaded: Loaded | undefined;
  try {
    loaded = await loadReport(command, outcome);
    if (loaded === undefined) return crashed('no-report', `exit code ${exitCode} and no reporter output; stderr: ${outcome.stderr.slice(-500)}`);
  } catch (error) {
    if (!(error instanceof ReporterParseError)) throw error;
    return crashed('unparseable-report', error.message);
  }
  const { report, fallback, evidencePath } = loaded;
  if (exitCode !== 0 && report.failed === 0 && report.failures.length === 0) {
    return crashed('exited-without-failures', `exit code ${exitCode} but the report lists no failing test; stderr: ${outcome.stderr.slice(-500)}`);
  }
  if (evidencePath !== undefined) evidence.evidencePath = evidencePath;
  const { failures, ...totals } = report;
  const result: IntakeResult = { status: 'completed', runner, packageManager, exitCode, durationMs: outcome.durationMs, totals, failures: classify(await withFiles(command, failures)), evidence };
  return fallback === undefined ? result : { ...result, reporterFallback: fallback };
}

/** Yarn's Plug'n'Play has no `node_modules` for the runner to be found in: say so instead of guessing. */
async function pnpProblem(repoDir: string): Promise<string | undefined> {
  const { nodeLinker } = await readYarnrc(repoDir);
  return nodeLinker === 'pnp' ? "Plug'n'Play is not supported: .yarnrc.yml sets nodeLinker: pnp, so there is no node_modules/.bin to run the tests from; use nodeLinker: node-modules" : undefined;
}

/** `projectDir` is the repository; with `options.packageDir` the tests run in that package inside it. */
export async function runIntake(projectDir: string, runDir: string, options: IntakeOptions): Promise<IntakeResult> {
  const repo = resolve(requireString('projectDir', projectDir));
  const run = resolve(requireString('runDir', runDir));
  validateOptions(options);
  const project = packageCwd(repo, options.packageDir);
  const pnp = await pnpProblem(repo);
  if (pnp !== undefined) return { status: 'unsupported', reason: 'pnp-not-supported', detail: pnp };
  const detected = await detectProject(project, repo);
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
