/** Types for the plain-JavaScript reporter, which is loaded by the patient's own Vitest. */
export function stripAnsi(text: string): string;

export default class WinShiftEvidenceReporter {
  onTestRunStart(): void;
  onTestCaseResult(testCase: unknown): void;
  onTestRunEnd(testModules?: unknown, unhandledErrors?: unknown, reason?: unknown): void;
  onFinished(files?: unknown, errors?: unknown): void;
}
