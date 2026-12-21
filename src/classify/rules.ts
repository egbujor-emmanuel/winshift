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
 *  7. SHORT_PATH          one side has an 8.3 segment (`USERNA~1`, `USERNA%7E1`) where the other side
 *                         spells the same path another way; before 8 and 9 so it is not reported as a
 *                         separator or drive difference
 *  8. DRIVE_LETTER        a drive-letter path compared with a relative path, "across drives",
 *                         a `file:///` URL with a drive letter on one side only, or the
 *                         ERR_INVALID_FILE_URL_PATH / "File URL path must be absolute" error
 *                         (in the message, the stack, the actual value or a `+` diff line)
 *  9. PATH_SEPARATOR      expected/actual differ only by \ vs /, a `-` and the `+` line at the same
 *                         position differ only by \ vs /, both forms in one message, or a
 *                         backslash path inside an invalid URL/URI/IRI error
 * 10. CASE_INSENSITIVE    two paths equal ignoring case but not exactly
 * 11. OTHER (rule `none`) nothing above matched
 *
 * Error-code rules (1-5) read the message and the stack. Text-shape rules
 * (6-10) read only the message, expected, actual and the diff lines: a stack is full of
 * backslash paths and says nothing about what the test compared.
 * Evidence is always the exact substring of the input that matched.
 */

import { parseDiff, separatorInDiffLines } from './diff-lines.ts';
import type { DiffHunk } from './diff-lines.ts';
import { shortPathDifference } from './short-path.ts';
import {
  backslashPathTokens,
  escapedCrDifference,
  fileUrlDriveDifference,
  firstCaseOnlyMatch,
  inlineEnvRejection,
  sameLineSequence,
  separatorPair,
  slashTokens,
  toForwardSlashes,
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
  | 'SHORT_PATH'
  | 'OTHER';

export interface FailureInput {
  message: string;
  stack?: string;
  expected?: string;
  actual?: string;
  /** The runner's `-`/`+` diff of expected against actual. */
  diff?: string;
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
  hunks: DiffHunk[];
  /** The `-` lines and the `+` lines of the diff, each joined by newlines. */
  removed: string;
  added: string;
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

const FILE_URL_ERROR = /ERR_INVALID_FILE_URL_PATH|File URL path must be absolute/;

/** The file-URL error in the message or stack, in the actual value, or on a `+` diff line. */
function fileUrlError(ctx: Context): string | undefined {
  for (const text of [ctx.errorText, ctx.actual, ctx.added]) {
    const found = text === undefined ? null : FILE_URL_ERROR.exec(text);
    if (found) return found[0];
  }
  return undefined;
}

function shortPathCompare(ctx: Context): string | undefined {
  const left = [ctx.expected, ctx.removed].filter((v) => v !== undefined && v !== '').join('\n');
  const right = [ctx.actual, ctx.added].filter((v) => v !== undefined && v !== '').join('\n');
  return shortPathDifference(left, right);
}

function separatorInDiff(ctx: Context): string | undefined {
  return separatorInDiffLines(ctx.hunks);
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
  return separatorPair(expected, actual);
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
  // The short name of a folder against its long name: before the drive and separator rules.
  { cls: 'SHORT_PATH', id: 'short-path-8dot3', match: shortPathCompare },
  // A drive-less or relative path was turned into a file URL (`fileURLToPath`, `pathToFileURL` on a bare path).
  { cls: 'DRIVE_LETTER', id: 'drive-letter-file-url-error', match: fileUrlError },
  regexRule('DRIVE_LETTER', 'drive-letter-phrase', /relative paths? across drives/i, 'shape'),
  { cls: 'DRIVE_LETTER', id: 'drive-letter-file-url', match: driveUrlCompare },
  { cls: 'DRIVE_LETTER', id: 'drive-letter-compare', match: driveCompare },
  { cls: 'PATH_SEPARATOR', id: 'path-separator-diff', match: separatorDiff },
  { cls: 'PATH_SEPARATOR', id: 'path-separator-diff-lines', match: separatorInDiff },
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
  const hunks = parseDiff(optionalString(input.diff, 'diff'));
  const shapeTexts = [input.message, expected, actual].filter((v): v is string => v !== undefined);
  const errorText = stack === undefined ? input.message : `${input.message}\n${stack}`;
  const removed = hunks.flatMap((hunk) => hunk.removed).join('\n');
  const added = hunks.flatMap((hunk) => hunk.added).join('\n');
  return { message: input.message, expected, actual, errorText, shapeTexts, hunks, removed, added };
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
