/**
 * Recover `expected` and `actual` from assertion text when the reporter has no
 * structured field for them. Both helpers read the text a bounded number of
 * times: `indexOf` and line splits only.
 */
export interface ExpectedActual {
  expected?: string;
  actual?: string;
}

// Vitest/Chai: `expected <actual> to deeply equal <expected>`. Longest connective first at a tie.
const CONNECTIVES = [' to deeply equal ', ' to strictly equal ', ' to equal ', ' to be '];

/** Parse the first line of a Vitest/Chai equality message. */
export function fromChaiMessage(message: string): ExpectedActual {
  const newline = message.indexOf('\n');
  const line = newline === -1 ? message : message.slice(0, newline);
  const start = line.indexOf('expected ');
  if (start === -1) return {};
  const body = line.slice(start + 'expected '.length);
  let best = -1;
  let connective = '';
  for (const candidate of CONNECTIVES) {
    const at = body.indexOf(candidate);
    if (at !== -1 && (best === -1 || at < best)) {
      best = at;
      connective = candidate;
    }
  }
  if (best === -1) return {};
  return { actual: body.slice(0, best), expected: body.slice(best + connective.length) };
}

/** Parse Jest's matcher block: lines `Expected: ...` and `Received: ...`. */
export function fromJestMatcher(message: string): ExpectedActual {
  const result: ExpectedActual = {};
  for (const line of message.split('\n')) {
    const trimmed = line.trim();
    if (result.expected === undefined && trimmed.startsWith('Expected: ')) result.expected = trimmed.slice('Expected: '.length);
    else if (result.actual === undefined && trimmed.startsWith('Received: ')) result.actual = trimmed.slice('Received: '.length);
  }
  return result;
}

/** Parse a `- actual` / `+ expected` diff body (AVA's `Difference (- actual, + expected):`). */
export function fromDiffLines(diff: string): ExpectedActual {
  const actual: string[] = [];
  const expected: string[] = [];
  for (const line of diff.split('\n')) {
    if (line.startsWith('- ')) actual.push(line.slice(2).trim());
    else if (line.startsWith('+ ')) expected.push(line.slice(2).trim());
  }
  const result: ExpectedActual = {};
  if (actual.length > 0) result.actual = actual.join('\n');
  if (expected.length > 0) result.expected = expected.join('\n');
  return result;
}

/** Prefer whichever of the helpers found something; Jest's matcher block first, then Chai's one-liner. */
export function fromAssertionText(message: string): ExpectedActual {
  const jest = fromJestMatcher(message);
  if (jest.expected !== undefined || jest.actual !== undefined) return jest;
  return fromChaiMessage(message);
}

/** Split `Error: msg\n    at stack...` into message and stack at the first stack frame. */
export function splitMessageAndStack(text: string): { message: string; stack?: string } {
  const lines = text.split('\n');
  const frame = lines.findIndex((line) => line.trimStart().startsWith('at ') && line.startsWith(' '));
  if (frame <= 0) return { message: text };
  return { message: lines.slice(0, frame).join('\n'), stack: lines.slice(frame).join('\n') };
}
