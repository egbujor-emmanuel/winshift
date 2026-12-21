/**
 * WinShift evidence reporter for Vitest.
 *
 * Vitest's JSON reporter keeps only `failureMessages`, which Vitest shortens
 * (`expected [ Array(1) ] to deeply equal [ Array(1) ]`). The structured
 * `expected`, `actual` and `diff` stay on each error in memory, so this reporter
 * writes them to the file named by WINSHIFT_VITEST_OUT.
 *
 * It is loaded by the patient project's own Vitest, from outside our package:
 * plain JavaScript, imports from `node:` only. Two reporter APIs are supported,
 * never both for one run:
 *  - Vitest 4 and later (and 3.x): onTestCaseResult + onTestRunEnd
 *  - Vitest 1 to 3: onFinished (skipped when the first API was seen)
 * No hook throws: a problem is recorded in the output and the run carries on.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const OUT_VARIABLE = 'WINSHIFT_VITEST_OUT';
const MAX_STRING = 20_000;
const MAX_TOTAL_CHARS = 1_500_000;
const MAX_ERRORS_PER_TEST = 5;
const MAX_UNHANDLED = 50;
const MAX_PROBLEMS = 20;
const ESC = '\u001b';
const ERROR_FIELDS = ['name', 'message', 'stack', 'expected', 'actual', 'diff', 'code'];

function inRange(code, low, high) {
  return code >= low && code <= high;
}

/** Index just past the CSI sequence that starts at `start` (an ESC), or -1. One forward scan. */
function csiEnd(text, start) {
  if (text[start + 1] !== '[') return -1;
  let i = start + 2;
  while (i < text.length && inRange(text.charCodeAt(i), 0x30, 0x3f)) i++;
  while (i < text.length && inRange(text.charCodeAt(i), 0x20, 0x2f)) i++;
  return i < text.length && inRange(text.charCodeAt(i), 0x40, 0x7e) ? i + 1 : -1;
}

export function stripAnsi(text) {
  if (!text.includes(ESC)) return text;
  const parts = [];
  let from = 0;
  let esc = text.indexOf(ESC);
  while (esc !== -1) {
    const end = csiEnd(text, esc);
    if (end === -1) {
      esc = text.indexOf(ESC, esc + 1);
      continue;
    }
    parts.push(text.slice(from, esc));
    from = end;
    esc = text.indexOf(ESC, end);
  }
  parts.push(text.slice(from));
  return parts.join('');
}

function clip(text) {
  const clean = stripAnsi(text);
  if (clean.length <= MAX_STRING) return clean;
  return `${clean.slice(0, MAX_STRING)}\n[truncated ${clean.length - MAX_STRING} characters]`;
}

/** A bounded string for any value, or undefined for undefined and null. */
function asText(value) {
  if (value === undefined || value === null) return undefined;
  if (typeof value === 'string') return clip(value);
  try {
    return clip(JSON.stringify(value) ?? String(value));
  } catch {
    return clip(String(value));
  }
}

function readProperty(source, key) {
  try {
    return source[key];
  } catch {
    return undefined;
  }
}

function serializeError(error) {
  const source = error !== null && typeof error === 'object' ? error : { message: String(error) };
  /** `message` is always present; a field the error lacks (or null) leaves the default. */
  const out = { message: '' };
  for (const key of ERROR_FIELDS) {
    const text = asText(readProperty(source, key));
    if (text !== undefined) out[key] = text;
  }
  return out;
}

function serializeErrors(errors) {
  return Array.isArray(errors) ? errors.slice(0, MAX_ERRORS_PER_TEST).map(serializeError) : [];
}

export default class WinShiftEvidenceReporter {
  constructor() {
    this.reset();
  }

  reset() {
    this.totals = { total: 0, passed: 0, failed: 0, skipped: 0 };
    this.failures = [];
    this.omitted = 0;
    this.chars = 0;
    this.problems = [];
    this.sawCaseApi = false;
    this.written = false;
  }

  onTestRunStart() {
    this.reset();
  }

  /** Vitest 3 and later: one call per finished test. */
  onTestCaseResult(testCase) {
    this.sawCaseApi = true;
    this.guard('onTestCaseResult', () => this.addCase(testCase));
  }

  /** Vitest 3 and later: the run is over. */
  onTestRunEnd(testModules, unhandledErrors, reason) {
    this.guard('onTestRunEnd', () => {
      for (const module of testModules ?? []) this.addModuleErrors(module);
    });
    this.finish(unhandledErrors, reason);
  }

  /** Vitest 1 to 3. Ignored when the case API reported the run. */
  onFinished(files, errors) {
    if (this.sawCaseApi || this.written) return;
    this.guard('onFinished', () => {
      for (const file of files ?? []) this.walk(file, file, []);
    });
    this.finish(errors, undefined);
  }

  guard(hook, action) {
    try {
      action();
    } catch (error) {
      if (this.problems.length < MAX_PROBLEMS) this.problems.push(`${hook}: ${asText(readProperty(error ?? {}, 'message') ?? error)}`);
    }
  }

  /** Keep `entry` only while the output stays under the total size bound. */
  fits(entry) {
    const size = JSON.stringify(entry).length;
    if (this.chars + size > MAX_TOTAL_CHARS) return false;
    this.chars += size;
    return true;
  }

  addFailure(file, fullName, errors) {
    const entry = { file: asText(file) ?? '', fullName: asText(fullName) ?? '', errors: serializeErrors(errors) };
    if (this.fits(entry)) this.failures.push(entry);
    else this.omitted++;
  }

  addCase(testCase) {
    const result = testCase.result();
    const state = result?.state;
    this.totals.total++;
    if (state === 'passed') this.totals.passed++;
    else if (state === 'failed') {
      this.totals.failed++;
      this.addFailure(testCase.module?.moduleId, testCase.fullName, result.errors);
    } else this.totals.skipped++;
  }

  addModuleErrors(module) {
    const errors = typeof module?.errors === 'function' ? module.errors() : [];
    if (errors.length > 0) this.addFailure(module.moduleId, '(test suite failed to run)', errors);
  }

  /** Legacy task tree: files hold suites hold tests. */
  walk(task, file, names) {
    if (task.type === 'test' || task.type === 'custom') {
      this.addLegacyTest(task, file, names);
      return;
    }
    const path = task.type === 'suite' ? [...names, task.name] : names;
    const ownErrors = task.result?.errors;
    if (Array.isArray(ownErrors) && ownErrors.length > 0) {
      this.addFailure(file.filepath ?? file.name, [...path, '(test suite failed to run)'].join(' > '), ownErrors);
    }
    for (const child of task.tasks ?? []) this.walk(child, file, path);
  }

  addLegacyTest(task, file, names) {
    const state = task.result?.state;
    this.totals.total++;
    if (state === 'pass') this.totals.passed++;
    else if (state === 'fail') {
      this.totals.failed++;
      this.addFailure(file.filepath ?? file.name, [...names, task.name].join(' > '), task.result.errors);
    } else this.totals.skipped++;
  }

  finish(unhandledErrors, reason) {
    if (this.written) return;
    this.written = true;
    const unhandled = [];
    this.guard('unhandled errors', () => {
      for (const error of Array.isArray(unhandledErrors) ? unhandledErrors.slice(0, MAX_UNHANDLED) : []) {
        const entry = serializeError(error);
        if (this.fits(entry)) unhandled.push(entry);
      }
    });
    this.write(unhandled, reason);
  }

  write(unhandledErrors, reason) {
    const target = process.env[OUT_VARIABLE];
    if (typeof target !== 'string' || target === '') return;
    try {
      const output = {
        version: 1,
        reason: typeof reason === 'string' ? reason : undefined,
        totals: this.totals,
        failures: this.failures,
        omittedFailures: this.omitted,
        unhandledErrors,
        problems: this.problems,
      };
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, JSON.stringify(output));
    } catch {
      // The run must not fail because the evidence file could not be written.
    }
  }
}
