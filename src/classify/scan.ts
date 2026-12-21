/**
 * Linear-time text scanning for the classifier.
 *
 * Error messages and stacks come from other people's test suites, so they are
 * untrusted and can be huge. Every helper here reads its input a bounded
 * number of times: no regular expression has a quantifier that can be
 * re-entered after a failed attempt (the cause of super-linear backtracking).
 */

const PATH_DELIMS = /[\s'"`]+/;
const ANY_PATH_DELIMS = /[\s'"`<>|*?]+/;
const BACKSLASH_BETWEEN_NAME_CHARS = /[\w.-]\\+[\w.-]/;

/** Maximal runs of `text` that hold none of whitespace, quotes or backticks. */
export function quoteFreeTokens(text: string): string[] {
  return text.split(PATH_DELIMS).filter((token) => token !== '');
}

/** The first quote-free token that holds a backslash, or `undefined`. */
export function firstBackslashToken(text: string): string | undefined {
  return quoteFreeTokens(text).find((token) => token.includes('\\'));
}

/** Every run of backslashes becomes one `/`. */
export function toForwardSlashes(text: string): string {
  return text.replaceAll(/\\+/g, '/');
}

/**
 * The first backslash token of whichever of `a` and `b` has a backslash, when the two are equal
 * once separators are normalised and only one has a backslash; else `undefined`.
 */
export function separatorPair(a: string, b: string): string | undefined {
  if (a.includes('\\') === b.includes('\\')) return undefined;
  if (toForwardSlashes(a) !== toForwardSlashes(b)) return undefined;
  return firstBackslashToken(a.includes('\\') ? a : b);
}

/** Quote-free tokens with a backslash run between two name characters (`a\b`). */
export function backslashPathTokens(text: string): string[] {
  return quoteFreeTokens(text).filter((token) => BACKSLASH_BETWEEN_NAME_CHARS.test(token));
}

// Alternation of fixed words only: nothing to backtrack into.
const INVALID_URL_PHRASE = /InvalidIriError|Invalid IRI|Invalid URI|Invalid URL|ERR_INVALID_URL|isn't allowed in a path/i;

/**
 * The first backslash path token of a message that names an invalid URL, URI or IRI
 * (a `path.join` result that was put into one), or `undefined`. One phrase search, then one token scan.
 */
export function urlBackslashToken(text: string): string | undefined {
  if (!INVALID_URL_PHRASE.test(text)) return undefined;
  return backslashPathTokens(text)[0];
}

const ESCAPED_CR = /(?<!\\)\\r(?!\w)/g;

/**
 * A literal `\r` escape (as `util.inspect` prints a carriage return) when removing every such
 * escape from `a` and `b` makes them equal, else `undefined`. Linear: one replace per side.
 */
export function escapedCrDifference(a: string, b: string): string | undefined {
  if (a === b || !(a.includes('\\r') || b.includes('\\r'))) return undefined;
  if (a.replaceAll(ESCAPED_CR, '') !== b.replaceAll(ESCAPED_CR, '')) return undefined;
  return '\\r';
}

/** Tokens, delimited by whitespace, quotes and shell metacharacters, that hold a `/` or a `\`. */
export function slashTokens(text: string): string[] {
  return text.split(ANY_PATH_DELIMS).filter((token) => token.includes('\\') || token.includes('/'));
}

/**
 * The text from the first `first` match to the first `second` match after it on
 * the same line, or `undefined`. If the first match of `first` on a line has no
 * `second` after it, no later one has either, so each line is read once.
 */
export function sameLineSequence(text: string, first: RegExp, second: RegExp): string | undefined {
  for (const line of text.split('\n')) {
    const head = first.exec(line);
    if (head === null) continue;
    const afterHead = head.index + head[0].length;
    const tail = second.exec(line.slice(afterHead));
    if (tail !== null) return line.slice(head.index, afterHead + tail.index + tail[0].length);
  }
  return undefined;
}

/**
 * The first candidate (by the order a pairwise scan would meet it) that equals an earlier
 * candidate ignoring case but not exactly. Groups by lower-cased text, so it reads the list once.
 */
export function firstCaseOnlyMatch(candidates: readonly string[]): string | undefined {
  const groups = new Map<string, { firstIndex: number; first: string; differing?: string }>();
  for (const [index, value] of candidates.entries()) {
    const key = value.toLowerCase();
    const group = groups.get(key);
    if (group === undefined) groups.set(key, { firstIndex: index, first: value });
    else if (group.differing === undefined && value !== group.first) group.differing = value;
  }
  let best: { firstIndex: number; differing: string } | undefined;
  for (const group of groups.values()) {
    if (group.differing === undefined) continue;
    if (best === undefined || group.firstIndex < best.firstIndex) {
      best = { firstIndex: group.firstIndex, differing: group.differing };
    }
  }
  return best?.differing;
}

const FILE_URL_PREFIX = 'file:///';
// A drive letter right after `file:///`: `C:` or its encoded form `C%3A`, not followed by a word character.
const URL_DRIVE = /[A-Za-z](?::|%3[Aa])(?!\w)/y;

interface FileUrlShape {
  /** The first drive prefix (`C:/`) of a `file:///` URL, or `undefined`. */
  drive?: string;
  /** At least one `file:///` URL has no drive letter. */
  driveless: boolean;
}

function fileUrlShape(text: string): FileUrlShape {
  const shape: FileUrlShape = { driveless: false };
  let from = text.indexOf(FILE_URL_PREFIX);
  while (from !== -1) {
    const start = from + FILE_URL_PREFIX.length;
    URL_DRIVE.lastIndex = start;
    const found = URL_DRIVE.exec(text);
    if (found === null) shape.driveless = true;
    else if (shape.drive === undefined) {
      const next = text.charAt(start + found[0].length);
      shape.drive = next === '/' || next === '\\' ? `${found[0]}${next}` : found[0];
    }
    from = text.indexOf(FILE_URL_PREFIX, start);
  }
  return shape;
}

/**
 * The drive prefix (`C:/`) that one side has in a `file:///` URL while every `file:///` URL on the
 * other side lacks it, wherever in the text the URLs are. `undefined` when the sides agree or one has no URL.
 * One `indexOf` pass and one sticky match per URL.
 */
export function fileUrlDriveDifference(a: string, b: string): string | undefined {
  const left = fileUrlShape(a);
  const right = fileUrlShape(b);
  if (left.drive !== undefined && right.drive === undefined && right.driveless) return left.drive;
  if (right.drive !== undefined && left.drive === undefined && left.driveless) return right.drive;
  return undefined;
}

const NOT_RECOGNIZED = ' is not recognized as an internal or external command';
const ENV_ASSIGNMENT = /[A-Za-z_]\w*=/y;
const UPPER_NAME = /[A-Z][A-Z0-9_]*$/y;
const WORD_CHAR = /\w/;

function isWordAt(text: string, index: number): boolean {
  return index >= 0 && index < text.length && WORD_CHAR.test(text.charAt(index));
}

function startsEnvOperand(body: string, at: number): boolean {
  ENV_ASSIGNMENT.lastIndex = at;
  if (ENV_ASSIGNMENT.test(body)) return true;
  UPPER_NAME.lastIndex = at;
  return UPPER_NAME.test(body);
}

/** Offset in `body` of the leftmost `NAME=value` or `UPPER_NAME` operand that starts at a word boundary. */
function operandStart(body: string): number {
  for (let at = 0; at < body.length; at++) {
    if (!isWordAt(body, at - 1) && startsEnvOperand(body, at)) return at;
  }
  return -1;
}

function phraseEvidence(text: string, phraseAt: number): string | undefined {
  const end = text.charAt(phraseAt - 1) === "'" ? phraseAt - 1 : phraseAt;
  let bodyStart = end;
  while (bodyStart > 0 && !/[\s']/.test(text.charAt(bodyStart - 1))) bodyStart--;
  const offset = operandStart(text.slice(bodyStart, end));
  if (offset < 0) return undefined;
  let start = bodyStart + offset;
  const quoted = offset === 0 && text.charAt(start - 1) === "'" && !isWordAt(text, start - 2);
  if (quoted) start--;
  return text.slice(start, phraseAt + NOT_RECOGNIZED.length);
}

/**
 * cmd.exe rejecting an inline environment assignment: `'NAME=value' is not recognized ...`
 * or `NAME is not recognized ...`. The phrase is located first; only the single
 * word before it is examined, so a long line of `A=A=A=` costs one pass.
 */
export function inlineEnvRejection(text: string): string | undefined {
  let from = text.indexOf(NOT_RECOGNIZED);
  while (from !== -1) {
    const evidence = phraseEvidence(text, from);
    if (evidence !== undefined) return evidence;
    from = text.indexOf(NOT_RECOGNIZED, from + 1);
  }
  return undefined;
}
