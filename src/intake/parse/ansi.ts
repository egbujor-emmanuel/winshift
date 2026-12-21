/**
 * Remove ANSI escape sequences (CSI: ESC [ params intermediates final).
 * One forward pass, no regular expression, so the cost is linear in the input.
 */
function inRange(code: number, low: number, high: number): boolean {
  return code >= low && code <= high;
}

/** Index just past the CSI sequence that starts at `start` (the ESC), or -1 when it is not one. */
function csiEnd(text: string, start: number): number {
  if (text[start + 1] !== '[') return -1;
  let i = start + 2;
  while (i < text.length && inRange(text.charCodeAt(i), 0x30, 0x3f)) i++;
  while (i < text.length && inRange(text.charCodeAt(i), 0x20, 0x2f)) i++;
  if (i < text.length && inRange(text.charCodeAt(i), 0x40, 0x7e)) return i + 1;
  return -1;
}

export function stripAnsi(text: string): string {
  if (!text.includes('\u001b')) return text;
  const parts: string[] = [];
  let from = 0;
  let esc = text.indexOf('\u001b');
  while (esc !== -1) {
    const end = csiEnd(text, esc);
    if (end === -1) {
      esc = text.indexOf('\u001b', esc + 1);
      continue;
    }
    parts.push(text.slice(from, esc));
    from = end;
    esc = text.indexOf('\u001b', end);
  }
  parts.push(text.slice(from));
  return parts.join('');
}
