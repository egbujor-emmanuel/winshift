/**
 * What a headless Tirion run leaves behind: the `result-json` object on stdout and, when the plan is used up, a
 * `quota exhausted; resets in <wait> (<local time>)` line on stderr. Both come from another program, so both are
 * validated; a malformed one is a typed failure, never an exception.
 */

const MAX_FINAL_TEXT = 20_000;

export interface TirionResult {
  sessionId: string | undefined;
  outcomeStatus: string | undefined;
  exitClassification: string | undefined;
  exitCode: number | undefined;
  finalText: string;
  /** `usage.turn.estimated_usd_micros`: millionths of a dollar. */
  costMicros: number | undefined;
}

export type ParsedResult = { ok: true; result: TirionResult } | { ok: false; detail: string };

export interface Quota {
  /** The line as Tirion printed it. */
  line: string;
  /** The wait, for example `1h 6m`. */
  resetsIn?: string;
  /** The reset time in local time, as printed: `2026-12-21 20:10`. */
  resetsAt?: string;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined;
}

function num(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/** The JSON object in stdout: the whole text, or the span from the first `{` to the last `}` when a banner surrounds it. */
function jsonObjectOf(stdout: string): unknown {
  const text = stdout.trim();
  try {
    return JSON.parse(text);
  } catch {
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start === -1 || end <= start) return undefined;
    try {
      return JSON.parse(text.slice(start, end + 1));
    } catch {
      return undefined;
    }
  }
}

export function parseTirionResult(stdout: string): ParsedResult {
  const value = jsonObjectOf(stdout);
  if (!isObject(value)) return { ok: false, detail: 'stdout holds no result JSON object' };
  const outcome = isObject(value.outcome) ? value.outcome : {};
  const usage = isObject(value.usage) && isObject(value.usage.turn) ? value.usage.turn : {};
  const result: TirionResult = {
    sessionId: str(value.session_id),
    outcomeStatus: str(outcome.status),
    exitClassification: str(value.exit_classification),
    exitCode: num(value.exit_code),
    finalText: (typeof value.final_text === 'string' ? value.final_text : '').slice(0, MAX_FINAL_TEXT),
    costMicros: num(usage.estimated_usd_micros),
  };
  if (result.sessionId === undefined && result.outcomeStatus === undefined && result.exitClassification === undefined) {
    return { ok: false, detail: 'the JSON object has no session_id, outcome.status or exit_classification: not a Tirion result' };
  }
  return { ok: true, result };
}

const TIME = /\((\d{4}-\d{2}-\d{2} \d{2}:\d{2})\)/;
const WAIT_MARK = 'resets in ';

/** The quota line in stderr, with the wait and the reset time when it gives them. */
export function parseQuota(stderr: string): Quota | undefined {
  const line = stderr.split(/\r?\n/).find((candidate) => candidate.includes('quota exhausted'));
  if (line === undefined) return undefined;
  const quota: Quota = { line: line.trim().slice(0, 300) };
  const at = TIME.exec(line);
  if (at?.[1] !== undefined) quota.resetsAt = at[1];
  const markAt = line.indexOf(WAIT_MARK);
  if (markAt !== -1) {
    const rest = line.slice(markAt + WAIT_MARK.length);
    const open = rest.indexOf('(');
    const wait = (open === -1 ? rest : rest.slice(0, open)).trim();
    if (wait !== '') quota.resetsIn = wait;
  }
  return quota;
}

/** Did Tirion say its provider stream broke? */
export function hasStreamFailure(stderr: string): boolean {
  return stderr.includes('provider stream failed');
}
