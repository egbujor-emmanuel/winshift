/**
 * Windows 8.3 short names in paths (`USERNA~1` for `User Name`).
 *
 * `os.tmpdir()` returns the short form of a profile folder while `fs.realpath`
 * and URL resolution give the long one, so a test compares two spellings of
 * one path. Every scan here reads its input a bounded number of times: the
 * segment pattern has a bounded quantifier that cannot be re-entered, and a
 * fixed number of short-name tokens is compared with a fixed number of tokens
 * from the other side.
 */

import { quoteFreeTokens, toForwardSlashes } from './scan.ts';

// `NAME~N`: 1-6 name characters, a raw `~` or an encoded `%7E`, a digit, at a segment start.
const SHORT_SEGMENT = /(?<![\w$%~.-])[\w$-]{1,6}(?:~|%7[Ee])\d(?!\w)/;
const MAX_SHORT_TOKENS = 16;
const MAX_OTHER_TOKENS = 4096;

interface ShortToken {
  segment: string;
  /** Text before the segment, separators as `/`. */
  head: string;
  /** Text after the segment, separators as `/`. */
  tail: string;
}

function shortTokens(text: string): ShortToken[] {
  const found: ShortToken[] = [];
  for (const token of quoteFreeTokens(text)) {
    const match = SHORT_SEGMENT.exec(token);
    if (match === null) continue;
    found.push({
      segment: match[0],
      head: toForwardSlashes(token.slice(0, match.index)),
      tail: toForwardSlashes(token.slice(match.index + match[0].length)),
    });
    if (found.length >= MAX_SHORT_TOKENS) break;
  }
  return found;
}

/** `other` (separators as `/`) is the same path as `short` spelled without the short segment. */
function isCounterpart(short: ShortToken, other: string): boolean {
  if (other.includes(short.segment)) return false;
  const { head, tail } = short;
  // The short folder was replaced by one other segment: same head, same tail.
  const replaced =
    head.endsWith('/') &&
    other.length > head.length + tail.length &&
    other.startsWith(head) &&
    other.endsWith(tail) &&
    !other.slice(head.length, other.length - tail.length).includes('/');
  if (replaced) return true;
  // A relative path to the short folder collapsed on the other side: only the tail still lines up.
  return tail.length >= 2 && tail.startsWith('/') && other.endsWith(tail);
}

function counterpartOf(shorts: ShortToken[], otherText: string): string | undefined {
  if (shorts.length === 0) return undefined;
  const others = quoteFreeTokens(otherText)
    .slice(0, MAX_OTHER_TOKENS)
    .map((token) => toForwardSlashes(token));
  for (const short of shorts) {
    if (others.some((other) => isCounterpart(short, other))) return short.segment;
  }
  return undefined;
}

/**
 * The 8.3 segment (`USERNA~1`, `USERNA%7E1`) that one side spells where the other side spells
 * the same path another way, or `undefined`. Either side may hold the short form.
 */
export function shortPathDifference(left: string, right: string): string | undefined {
  if (left === right) return undefined;
  return counterpartOf(shortTokens(left), right) ?? counterpartOf(shortTokens(right), left);
}
