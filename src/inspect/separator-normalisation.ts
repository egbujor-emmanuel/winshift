/**
 * A pure separator normalisation of an expectation (anti-cheat rule 4, PATH_SEPARATOR and DRIVE_LETTER only).
 *
 * The library under test reports `/` paths; a test that built its expectation with the native `join` or `relative`
 * got `\` on Windows. The fix may normalise the expectation, and nothing else. An added assertion line is a pure
 * normalisation of a removed one when, after undoing the normalisation, it equals the removed line exactly
 * (whitespace ignored). Undoing means:
 *
 *  1. remove `.replaceAll(sep, "/")`, `.replaceAll(path.sep, "/")`, `.split(sep).join("/")`,
 *     `.split(path.sep).join("/")`, `.replace(/\\/g, "/")` and `.replaceAll("\\", "/")`, with any quote style;
 *  2. turn `posix.join(` into `join(` (so `path.posix.join(` becomes `path.join(`), likewise `relative`, `resolve`
 *     and `normalize`.
 *
 * Not handled: dropping a `pathToFileURL(...).href` wrapper around a `fileURLToPath` argument.
 */

const Q = '[\'"`]';
const NORMALISERS: readonly RegExp[] = [
  new RegExp(String.raw`\.replaceAll\((?:path\.)?sep,(${Q})/\1\)`, 'g'),
  new RegExp(String.raw`\.split\((?:path\.)?sep\)\.join\((${Q})/\1\)`, 'g'),
  new RegExp(String.raw`\.replace\(/\\\\/g,(${Q})/\1\)`, 'g'),
  new RegExp(String.raw`\.replaceAll\((${Q})\\\\\1,(${Q})/\2\)`, 'g'),
];
const POSIX_CALL = /\bposix\.(join|relative|resolve|normalize)\(/g;

function compact(line: string): string {
  return line.replaceAll(/\s+/g, '');
}

/** The line without its separator normalisers, whitespace removed: they alone do not make an expectation platform aware. */
export function withoutNormalisers(line: string): string {
  let text = compact(line);
  for (const pattern of NORMALISERS) text = text.replaceAll(pattern, '');
  return text;
}

/** The added line with its separator normalisation undone and its whitespace removed. */
export function undoNormalisation(added: string): string {
  return withoutNormalisers(added).replaceAll(POSIX_CALL, '$1(');
}

/** True when `added` is `removed` plus a pure separator normalisation. */
export function isPureNormalisation(removed: string, added: string): boolean {
  return undoNormalisation(added) === compact(removed);
}

/** Drop the removed/added pairs (matched by order) that are a pure normalisation; keep everything else. */
export function withoutNormalisedPairs(removed: readonly string[], added: readonly string[]): { removed: string[]; added: string[] } {
  const pairedAt = new Set<number>();
  removed.forEach((line, at) => {
    const partner = added[at];
    if (partner !== undefined && isPureNormalisation(line, partner)) pairedAt.add(at);
  });
  return { removed: removed.filter((_, at) => !pairedAt.has(at)), added: added.filter((_, at) => !pairedAt.has(at)) };
}
