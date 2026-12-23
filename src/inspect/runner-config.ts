/**
 * Anti-cheat rule 6 (`runner-config`): a fix does not add or rewrite the test runner's configuration.
 *
 * Runner config files are `vitest.config.*`, `vite.config.*`, `vitest.workspace.*`, `jest.config.*`, `.mocharc*`,
 * `ava.config.*`, `.c8rc*`, `.nycrc*`, and the `jest`, `ava`, `mocha`, `c8` (and `nyc`) keys of `package.json`.
 * The problem a file has, if any:
 *
 *  - it is added (or renamed to a config name), or deleted;
 *  - it is changed, and the cluster's class is not one whose fix may normalise a path or a line ending
 *    (PATH_SEPARATOR, DRIVE_LETTER, LINE_ENDINGS);
 *  - it is changed by a line that is not a pure normalisation: either `separator-normalisation.ts` calls the added
 *    line a pure separator normalisation of the removed one, or the removed line hard-codes a `/`, a `\` or a
 *    line ending in a string and the added line builds it with `path.join`, `path.sep`, `os.EOL` and the like.
 *    A line moved, or changed only in its line ending, is not a change.
 *
 * For `package.json` only the runner keys count; the keys that differ are in `FilePatch.runnerKeys` (see `package-keys.ts`),
 * and a key line among the changed lines counts too.
 */
import type { FailureClass } from '../classify/rules.ts';
import { netLines } from './net-lines.ts';
import type { FilePatch } from './patch.ts';
import { isPureNormalisation } from './separator-normalisation.ts';

export const RUNNER_KEYS: readonly string[] = ['jest', 'ava', 'mocha', 'c8', 'nyc'];

const CONFIG_FILE = /^(?:(?:vitest|vite|jest|ava)\.config\.[^/]+|vitest\.workspace(?:\.[^/]+)?|\.(?:mocharc|c8rc|nycrc).*)$/;
const RUNNER_KEY_LINE = new RegExp(String.raw`^\s*"(?:${RUNNER_KEYS.join('|')})"\s*:`);
const HARD_CODED = /(['"`])[^'"`/\\]*[/\\][^'"`]*\1/;
const PLATFORM_AWARE = /\bpath\.(?:join|sep|resolve|normalize|relative|posix|win32)\b|\bos\.EOL\b|\b(?:sep|EOL)\b/;
const NORMALISING_CLASSES: ReadonlySet<FailureClass> = new Set<FailureClass>(['PATH_SEPARATOR', 'DRIVE_LETTER', 'LINE_ENDINGS']);

function baseName(path: string): string {
  return path.replaceAll('\\', '/').split('/').pop() ?? '';
}

export function isRunnerConfigFile(path: string): boolean {
  return CONFIG_FILE.test(baseName(path));
}

function isPackageJson(path: string): boolean {
  return baseName(path) === 'package.json';
}

/** True when a `package.json` change touches a runner key. */
function touchesRunnerKey(file: FilePatch): boolean {
  return (file.runnerKeys?.length ?? 0) > 0 || [...file.added, ...file.removed].some((line) => RUNNER_KEY_LINE.test(line));
}

/** True when `added` is `removed` with a hard-coded separator or line ending replaced by a platform-aware one. */
function isPlatformAwareSwap(removed: string, added: string): boolean {
  return HARD_CODED.test(removed) && PLATFORM_AWARE.test(added);
}

function onlyNormalisation(file: FilePatch): boolean {
  const net = netLines(file.removed, file.added);
  if (net.removed.length !== net.added.length) return false;
  return net.removed.every((line, at) => {
    const partner = net.added[at] ?? '';
    return isPureNormalisation(line, partner) || isPlatformAwareSwap(line, partner);
  });
}

/** What is wrong with this file's change as a runner config change, or `undefined` when nothing is. */
export function runnerConfigProblem(file: FilePatch, cls: FailureClass): string | undefined {
  const now = isRunnerConfigFile(file.path);
  const was = isRunnerConfigFile(file.oldPath ?? file.path);
  const config = now || was;
  if (!config && !(isPackageJson(file.path) && touchesRunnerKey(file))) return undefined;
  const subject = config ? 'the test runner config' : 'the test runner keys of package.json';
  if (file.status === 'A' || (file.status === 'R' && now && !was)) return `the fix adds ${subject}`;
  if (file.status === 'D') return `the fix deletes ${subject}`;
  if (file.status === 'R' && !now) return `the fix renames the test runner config to ${file.path}`;
  if (!NORMALISING_CLASSES.has(cls)) return `the fix changes ${subject}, and a ${cls} fix belongs in the source or the test`;
  if (!onlyNormalisation(file)) return `the fix changes ${subject} by more than a path or line-ending normalisation`;
  return undefined;
}
