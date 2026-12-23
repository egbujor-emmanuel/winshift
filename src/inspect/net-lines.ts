/** Lines left after cancelling lines that appear on both sides (a moved line is not a change). */
export function netLines(removed: readonly string[], added: readonly string[]): { removed: string[]; added: string[] } {
  const pending = new Map<string, number>();
  for (const line of added) pending.set(line.trim(), (pending.get(line.trim()) ?? 0) + 1);
  const gone: string[] = [];
  for (const line of removed) {
    const count = pending.get(line.trim()) ?? 0;
    if (count > 0) pending.set(line.trim(), count - 1);
    else gone.push(line);
  }
  const kept = added.filter((line) => {
    const count = pending.get(line.trim()) ?? 0;
    if (count > 0) pending.set(line.trim(), count - 1);
    return count > 0;
  });
  return { removed: gone, added: kept };
}
