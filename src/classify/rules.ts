/**
 * Deterministic classifier for failures that only happen on Windows.
 *
 * Rules are checked in this fixed order, most specific first; the first rule
 * that matches wins (see RULES below, which is the single source of truth):
 *
 *  1. COMMAND_LENGTH      ENAMETOOLONG, "command line is too long", WinError 206
 *  2. SYMLINK_PRIVILEGE   EPERM on a symlink call
 *  3. FILE_LOCK           EBUSY, "resource busy or locked", EPERM on unlink/rename/rmdir
 *  4. INLINE_ENV          cmd.exe rejecting `NAME=value cmd` / `'NAME' is not recognized`
 *  5. SHELL_SHIM          `spawn npm ENOENT`, `spawn ./cli.js ENOENT`, "not a valid Win32 application"
 *  6. LINE_ENDINGS        expected/actual differ only by \r\n vs \n (or a printed `\r` escape), or a \r appears
 *  7. DRIVE_LETTER        a drive-letter path compared with a relative path, "across drives",
 *                         a `file:///` URL with a drive letter on one side only, or the
 *                         ERR_INVALID_FILE_URL_PATH / "File URL path must be absolute" error
 *  8. PATH_SEPARATOR      expected/actual differ only by \ vs /, both forms in one message, or a
 *                         backslash path inside an invalid URL/URI/IRI error
 *  9. CASE_INSENSITIVE    two paths equal ignoring case but not exactly
 * 10. OTHER (rule `none`) nothing above matched
 *
 * Error-code rules (1-5) read the message and the stack. Text-shape rules
 * (6-9) read only the message, expected and actual: a stack is full of
 * backslash paths and says nothing about what the test compared.
 * Evidence is always the exact substring of the input that matched.
 */

import {
  backslashPathTokens,
  escapedCrDifference,
  fileUrlDriveDifference,
  firstBackslashToken,
  firstCaseOnlyMatch,
  inlineEnvRejection,
  sameLineSequence,
  slashTokens,
  urlBackslashToken,
} from './scan.ts';

export type FailureClass =
  | 'PATH_SEPARATOR'
  | 'LINE_ENDINGS'
  | 'FILE_LOCK'
  | 'SHELL_SHIM'
  | 'INLINE_ENV'
  | 'SYMLINK_PRIVILEGE'
  | 'CASE_INSENSITIVE'
  | 'COMMAND_LENGTH'
  | 'DRIVE_LETTER'
  | 'OTHER';

export interface FailureInput {
  message: string;
  stack?: string;
  expected?: string;
  actual?: string;
}

export interface Classification {
  cls: FailureClass;
  rule: string;
  evidence: string;
}

interface Context {
  message: string;
  expected: string | undefined;
  actual: string | undefined;
  errorText: string;
  shapeTexts: string[];
}

interface Rule {
  cls: FailureClass;
  id: string;
  match(ctx: Context): string | undefined;
}

function regexRule(cls: FailureClass, id: string, re: RegExp, field: 'errorText' | 'shape'): Rule {
  return {
    cls,
    id,
    match(ctx) {
      const texts = field === 'errorText' ? [ctx.errorText] : ctx.shapeTexts;
      for (const text of texts) {
        const found = re.exec(text);
        if (found) return found[0];
      }
      return undefined;
    },
  };
}

const DRIVE_PATH = /(?<![A-Za-z0-9])[A-Za-z]:[\\/](?![\\/])/;
const MAX_TOKENS_CHECKED = 256;
const EPERM_WORD = /\bEPERM\b/i;
const SYMLINK_WORD = /\bsymlink\b/i;
const FILE_OP_WORD = /\b(?:unlink|rename|rmdir)\b/i;

function toForwardSlashes(text: string): string {
  return text.replaceAll(/\\+/g, '/');
}

function lineEndingDiff(ctx: Context): string | undefined {
  const { expected, actual } = ctx;
  if (expected === undefined || actual === undefined || expected === actual) return undefined;
  const same = expected.replaceAll('\r\n', '\n') === actual.replaceAll('\r\n', '\n');
  return same ? '\r\n' : undefined;
}

function escapedCrDiff(ctx: Context): string | undefined {
  const { expected, actual } = ctx;
  if (expected === undefined || actual === undefined) return undefined;
  return escapedCrDifference(expected, actual);
}

function urlWithBackslash(ctx: Context): string | undefined {
  return urlBackslashToken(ctx.message);
}

function driveCompare(ctx: Context): string | undefined {
  const { expected, actual } = ctx;
  if (expected === undefined || actual === undefined) return undefined;
  const fromExpected = DRIVE_PATH.exec(expected)?.[0];
  const fromActual = DRIVE_PATH.exec(actual)?.[0];
  if (fromExpected && !fromActual) return fromExpected;
  if (fromActual && !fromExpected) return fromActual;
  return undefined;
}

function driveUrlCompare(ctx: Context): string | undefined {
  const { expected, actual } = ctx;
  if (expected === undefined || actual === undefined) return undefined;
  return fileUrlDriveDifference(expected, actual);
}

function separatorDiff(ctx: Context): string | undefined {
  const { expected, actual } = ctx;
  if (expected === undefined || actual === undefined) return undefined;
  if (expected.includes('\\') === actual.includes('\\')) return undefined;
  if (toForwardSlashes(expected) !== toForwardSlashes(actual)) return undefined;
  const withBackslash = expected.includes('\\') ? expected : actual;
  return firstBackslashToken(withBackslash);
}

function separatorInMessage(ctx: Context): string | undefined {
  // Each check reads the whole message, so look at a bounded number of distinct tokens.
  const tokens = [...new Set(backslashPathTokens(ctx.message))].slice(0, MAX_TOKENS_CHECKED);
  for (const token of tokens) {
    if (ctx.message.includes(toForwardSlashes(token))) return token;
  }
  return undefined;
}

function pathCandidates(ctx: Context): string[] {
  const values = [ctx.expected, ctx.actual].filter((v): v is string => v !== undefined);
  const candidates = [...values.filter((v) => /[\\/]/.test(v))];
  for (const text of [ctx.message, ...values]) {
    candidates.push(...slashTokens(text));
  }
  return candidates;
}

function caseOnlyDiff(ctx: Context): string | undefined {
  return firstCaseOnlyMatch(pathCandidates(ctx));
}

/** Ordered rule table: the first match wins. */
const RULES: readonly Rule[] = [
  regexRule('COMMAND_LENGTH', 'command-length', /ENAMETOOLONG|The command line is too long|WinError 206/, 'errorText'),
  { cls: 'SYMLINK_PRIVILEGE', id: 'symlink-eperm', match: (ctx) => sameLineSequence(ctx.errorText, EPERM_WORD, SYMLINK_WORD) },
  regexRule('FILE_LOCK', 'file-lock-code', /\bEBUSY\b|resource busy or locked/i, 'errorText'),
  { cls: 'FILE_LOCK', id: 'file-lock-eperm', match: (ctx) => sameLineSequence(ctx.errorText, EPERM_WORD, FILE_OP_WORD) },
  { cls: 'INLINE_ENV', id: 'inline-env', match: (ctx) => inlineEnvRejection(ctx.errorText) },
  regexRule(
    'SHELL_SHIM',
    'shell-shim-spawn',
    /\bspawn (?:npm|npx|pnpm|yarn|node-gyp|\.{1,2}[\\/][^\s]*\.js) ENOENT/,
    'errorText',
  ),
  regexRule('SHELL_SHIM', 'shell-shim-win32', /is not a valid Win32 application/, 'errorText'),
  { cls: 'LINE_ENDINGS', id: 'line-endings-diff', match: lineEndingDiff },
  regexRule('LINE_ENDINGS', 'line-endings-cr', /\r|\\r\\n/, 'shape'),
  { cls: 'LINE_ENDINGS', id: 'line-endings-escaped-cr', match: escapedCrDiff },
  // A drive-less or relative path was turned into a file URL (`fileURLToPath`, `pathToFileURL` on a bare path).
  regexRule('DRIVE_LETTER', 'drive-letter-file-url-error', /ERR_INVALID_FILE_URL_PATH|File URL path must be absolute/, 'errorText'),
  regexRule('DRIVE_LETTER', 'drive-letter-phrase', /relative paths? across drives/i, 'shape'),
  { cls: 'DRIVE_LETTER', id: 'drive-letter-file-url', match: driveUrlCompare },
  { cls: 'DRIVE_LETTER', id: 'drive-letter-compare', match: driveCompare },
  { cls: 'PATH_SEPARATOR', id: 'path-separator-diff', match: separatorDiff },
  { cls: 'PATH_SEPARATOR', id: 'path-separator-message', match: separatorInMessage },
  { cls: 'PATH_SEPARATOR', id: 'path-separator-url', match: urlWithBackslash },
  { cls: 'CASE_INSENSITIVE', id: 'case-insensitive-paths', match: caseOnlyDiff },
];

/** Rule ids in the order they are checked. */
export const RULE_ORDER: readonly string[] = RULES.map((rule) => rule.id);

function optionalString(value: unknown, name: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') {
    throw new TypeError(`classifyFailure: '${name}' must be a string when given, got ${typeof value}`);
  }
  return value;
}

function buildContext(input: FailureInput): Context {
  if (input === null || typeof input !== 'object') {
    throw new TypeError('classifyFailure: input must be an object with a string message');
  }
  if (typeof input.message !== 'string') {
    throw new TypeError(`classifyFailure: 'message' must be a string, got ${typeof input.message}`);
  }
  const stack = optionalString(input.stack, 'stack');
  const expected = optionalString(input.expected, 'expected');
  const actual = optionalString(input.actual, 'actual');
  const shapeTexts = [input.message, expected, actual].filter((v): v is string => v !== undefined);
  const errorText = stack === undefined ? input.message : `${input.message}\n${stack}`;
  return { message: input.message, expected, actual, errorText, shapeTexts };
}

export function classifyFailure(input: FailureInput): Classification {
  const ctx = buildContext(input);
  for (const rule of RULES) {
    const evidence = rule.match(ctx);
    if (evidence !== undefined && evidence !== '') {
      return { cls: rule.cls, rule: rule.id, evidence };
    }
  }
  return { cls: 'OTHER', rule: 'none', evidence: '' };
}
