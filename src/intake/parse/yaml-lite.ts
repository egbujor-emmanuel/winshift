/**
 * The small YAML subset that TAP diagnostic blocks use (Node's and AVA's):
 * `key: scalar`, `key:` with a nested map, quoted keys, single and double
 * quoted scalars, and block scalars (`|`, `|-`, `>`, `>-`). Anything else is
 * skipped. One forward pass over the lines, so the cost is linear.
 */
export interface YamlMap {
  [key: string]: YamlValue;
}
export type YamlValue = string | YamlMap;

interface Cursor {
  lines: string[];
  i: number;
}

function indentOf(line: string): number {
  let n = 0;
  while (n < line.length && line[n] === ' ') n++;
  return n;
}

// Node's TAP reporter doubles backslashes inside single quotes (`'a\\b'` is `a\b`); an unknown escape keeps its backslash.
const ESCAPES: Record<string, string> = { n: '\n', t: '\t', r: '\r', '\\': '\\', "'": "'", '"': '"' };

/** Undo the escapes Node and AVA write inside single or double quotes. */
function unescapeQuoted(body: string): string {
  if (!body.includes('\\')) return body;
  let out = '';
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (ch !== '\\' || i === body.length - 1) {
      out += ch;
      continue;
    }
    i++;
    const next = body[i];
    out += ESCAPES[next] ?? `\\${next}`;
  }
  return out;
}

function scalar(raw: string): string {
  const text = raw.trim();
  const quote = text[0];
  if (text.length >= 2 && (quote === "'" || quote === '"') && text.endsWith(quote)) {
    const body = text.slice(1, -1);
    return quote === "'" && !body.includes('\\') ? body.replaceAll("''", "'") : unescapeQuoted(body);
  }
  return text;
}

/** Index of the closing quote, honouring backslash escapes; -1 when unterminated. */
function closingQuote(text: string, quote: string): number {
  for (let i = 1; i < text.length; i++) {
    if (text[i] === '\\') i++;
    else if (text[i] === quote) return i;
  }
  return -1;
}

function splitKey(text: string): [string, string] | undefined {
  const first = text[0];
  if (first === "'" || first === '"') {
    const close = closingQuote(text, first);
    if (close === -1 || text[close + 1] !== ':') return undefined;
    return [unescapeQuoted(text.slice(1, close)), text.slice(close + 2).trim()];
  }
  const colon = text.indexOf(': ');
  if (colon !== -1) return [text.slice(0, colon), text.slice(colon + 2).trim()];
  return text.endsWith(':') ? [text.slice(0, -1), ''] : undefined;
}

function isBlockHeader(rest: string): boolean {
  return rest.length >= 1 && rest.length <= 2 && (rest[0] === '|' || rest[0] === '>') && (rest.length === 1 || rest[1] === '-' || rest[1] === '+');
}

function readBlockScalar(c: Cursor, keyIndent: number, header: string): string {
  const body: string[] = [];
  let blockIndent = -1;
  while (c.i < c.lines.length) {
    const line = c.lines[c.i];
    const blank = line.trim() === '';
    if (!blank && indentOf(line) <= keyIndent) break;
    if (!blank && blockIndent === -1) blockIndent = indentOf(line);
    body.push(blank ? '' : line.slice(Math.min(blockIndent, indentOf(line))));
    c.i++;
  }
  while (body.length > 0 && body[body.length - 1] === '') body.pop();
  return header[0] === '|' ? body.join('\n') : body.filter((line) => line !== '').join(' ');
}

function nextIndent(c: Cursor): number {
  for (let j = c.i; j < c.lines.length; j++) {
    if (c.lines[j].trim() !== '') return indentOf(c.lines[j]);
  }
  return -1;
}

function parseMap(c: Cursor, indent: number): YamlMap {
  const map: YamlMap = {};
  while (c.i < c.lines.length) {
    const line = c.lines[c.i];
    if (line.trim() === '') {
      c.i++;
      continue;
    }
    const own = indentOf(line);
    if (own < indent) break;
    c.i++;
    const pair = splitKey(line.slice(own));
    if (pair === undefined) continue;
    const [key, rest] = pair;
    if (isBlockHeader(rest)) map[key] = readBlockScalar(c, own, rest);
    else if (rest !== '') map[key] = scalar(rest);
    else {
      const child = nextIndent(c);
      map[key] = child > own ? parseMap(c, child) : '';
    }
  }
  return map;
}

export function parseYamlBlock(lines: string[]): YamlMap {
  const c: Cursor = { lines, i: 0 };
  const first = nextIndent(c);
  return first === -1 ? {} : parseMap(c, first);
}

/** A value as plain text: nested maps become `key: value` lines. */
export function yamlText(value: YamlValue | undefined): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value === 'string') return value;
  return Object.entries(value)
    .map(([key, inner]) => `${key}: ${yamlText(inner)}`)
    .join('\n');
}
