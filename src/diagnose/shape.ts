/**
 * The evidence shape: what two failures must share to have the same root cause. The cluster id hashes the class and
 * the shape, so nothing that varies from run to run or from machine to machine may survive in it.
 *
 *  1. URL-decode the evidence (`%7E` is `~`, `%20` is a space); malformed escapes stay as they are.
 *  2. Replace the profile directory (long, 8.3 and URL-encoded) with `<HOME>` and the temp directory with `<TMP>`.
 *  3. Replace a `mkdtemp` name, `<prefix>-XXXXXX` with six or more mixed alphanumerics, with `<prefix>-*`.
 *  4. Then by class:
 *     - PATH_SEPARATOR keeps only the kind of path (`relative`: `./`, `../` or bare; `absolute`: a drive, a root,
 *       `<HOME>` or `<TMP>`). File names, `#/json-pointer` fragments and the backslashes themselves are dropped.
 *     - DRIVE_LETTER is one shape: a drive-letter path and "File URL path must be absolute" share a root cause.
 *     - SHORT_PATH keeps the text; an 8.3 name that is not the profile's becomes `<SHORT>`.
 *     - every other class keeps the text.
 */
import type { FailureClass } from '../classify/rules.ts';
import type { Redactor } from '../util/redact.ts';

// A token starts after a delimiter; a `-` belongs to the prefix only if another `-` follows in the token, so the suffix
// is always what follows the last `-`: one way to match, linear time.
const SUFFIXED = /(?<![^\\/'"\s#])((?:[^-\\/'"\s#]|-(?=[^-\\/'"\s#]*-))*)-([A-Za-z0-9]{6,})(?![^\\/'"\s#])/g;
const ENCODED_RUN = /(?:%[0-9A-Fa-f]{2})+/g;
const SHORT_NAME = /(?<![A-Za-z0-9])[A-Za-z0-9_$%'@!#&(){}^`-]{1,6}~\d+(?![A-Za-z0-9])/g;
const ABSOLUTE = /^(?:<HOME>|<TMP>|[A-Za-z]:|[\\/])/;

/** URL-decode `text`, leaving any escape that is not valid UTF-8 alone. */
export function decodeUrl(text: string): string {
  return text.replace(ENCODED_RUN, (run) => {
    try {
      return decodeURIComponent(run);
    } catch {
      return run;
    }
  });
}

/** True for a name made by `mkdtemp`: at least two of upper case, lower case and digits, and not only digits. */
function isRandomSuffix(suffix: string): boolean {
  const kinds = [/[A-Z]/, /[a-z]/, /\d/].filter((kind) => kind.test(suffix)).length;
  return kinds >= 2 && !/^\d+$/.test(suffix);
}

export function starTempNames(text: string): string {
  return text.replace(SUFFIXED, (whole, prefix: string, suffix: string) => (isRandomSuffix(suffix) ? `${prefix}-*` : whole));
}

/** The evidence for people and prompts: decoded, without the profile name and with temp names starred. */
export function readableEvidence(text: string, redactor: Redactor): string {
  return starTempNames(redactor(decodeUrl(text)));
}

function pathKind(text: string): string {
  return ABSOLUTE.test(text.replace(/^['"`(\s]+/, '')) ? 'absolute' : 'relative';
}

/** The shape of one failure's evidence under `cls`. */
export function evidenceShape(cls: FailureClass, evidence: string, redactor: Redactor): string {
  const text = readableEvidence(evidence, redactor);
  if (cls === 'PATH_SEPARATOR') return `path:${pathKind(text)}`;
  if (cls === 'DRIVE_LETTER') return 'drive-letter';
  if (cls === 'SHORT_PATH') return text.replace(SHORT_NAME, '<SHORT>');
  return text;
}
