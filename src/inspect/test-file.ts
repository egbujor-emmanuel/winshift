const TEST_FILE = /(?:^|\/)(?:__tests__|tests?|spec)\/|\.(?:test|spec)\.[cm]?[jt]sx?$|(?:^|\/)test[-_.][^/]*\.[cm]?[jt]sx?$/;

/** True for a path that is a test file: by directory (`test/`, `tests/`, `spec/`, `__tests__/`) or by name, with either slash. */
export function isTestFile(path: string): boolean {
  return TEST_FILE.test(path.replaceAll('\\', '/'));
}
