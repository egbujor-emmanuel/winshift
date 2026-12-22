/** The title and body of the draft pull request for an accepted cluster. Text that comes from the patient is shown as inline code. The user's profile and temp directories never appear in either. */
import { redactProfile } from '../util/redact.ts';

export interface PrCheck {
  name: string;
  status: string;
  detail: string;
  /** A dashboard link, shown after the detail (the SonarQube project of the fix branch). */
  url?: string;
}

export interface PrBodyInput {
  upstream: string;
  clusterId: string;
  cls: string;
  evidence: string;
  tests: readonly string[];
  windowsBefore: string;
  windowsAfter: string;
  linuxRunUrl?: string;
  checks: readonly PrCheck[];
  sessionId?: string;
}

const MAX_TESTS = 30;

/** One line, no backticks, at most `max` characters: safe inside an inline code span. */
export function inline(text: string, max = 200): string {
  const line = text.replace(/\s+/g, ' ').replaceAll('`', "'").trim();
  return line.length > max ? `${line.slice(0, max - 3)}...` : line;
}

export function prTitle(input: Pick<PrBodyInput, 'cls' | 'upstream' | 'clusterId'>): string {
  return redactProfile(`fix(windows): ${input.cls} failures in ${input.upstream} (${input.clusterId})`);
}

function testLines(tests: readonly string[]): string[] {
  const shown = tests.slice(0, MAX_TESTS).map((test) => `- \`${inline(test)}\``);
  return tests.length > MAX_TESTS ? [...shown, `- ...and ${tests.length - MAX_TESTS} more`] : shown;
}

function linuxLine(url: string | undefined): string {
  return url === undefined ? 'Linux witness run: not available' : `Linux witness run: ${url}`;
}

export function buildPrBody(input: PrBodyInput): string {
  const checks = input.checks.map((check) => `- ${check.name}: **${check.status}** - ${inline(check.detail)}${check.url === undefined ? '' : ` - ${check.url}`}`);
  const lines = [
    `Opened by WinShift as a **draft** on our fork. Nothing here is merged; the upstream project \`${input.upstream}\` is untouched.`,
    '',
    `## Class\n\n\`${input.cls}\` - \`${inline(input.evidence)}\``,
    '',
    `## Failing tests (${input.tests.length})\n`,
    ...testLines(input.tests),
    '',
    '## Windows before and after\n',
    `- Before: ${inline(input.windowsBefore, 300)}`,
    `- After: ${inline(input.windowsAfter, 300)}`,
    '',
    '## Linux witness\n',
    linuxLine(input.linuxRunUrl),
    '',
    '## Anti-cheat and checks\n',
    ...checks,
    '',
    `## Tirion\n\nSession: \`${input.sessionId === undefined ? 'unknown' : inline(input.sessionId, 100)}\``,
    '',
    `Cluster \`${input.clusterId}\`, branch \`winshift/${input.clusterId}\`.`,
  ];
  return redactProfile(`${lines.join('\n')}\n`);
}
