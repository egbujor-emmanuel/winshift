/** Code-unit order, the same on every machine (unlike `localeCompare`). For ids, paths and dates that feed hashes, journal keys or reports. */
export function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
