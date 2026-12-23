/** A scripted SonarQube client for the Inspector tests: no HTTP, every call is recorded. */
import type { SonarClient, SonarResult } from '../../src/sonar/client.ts';
import type { SonarAnalysis, SonarGate, SonarIssues } from '../../src/sonar/parse.ts';

export interface FakeSonarParts {
  analysis?: SonarResult<SonarAnalysis> | (() => SonarResult<SonarAnalysis>);
  gate?: SonarResult<SonarGate>;
  issues?: SonarResult<SonarIssues>;
  mainBranch?: SonarResult<string>;
}

/** The night's main branch lookup (`SonarInspect.mainBranch`): `master` unless it is given a failure. */
export const mainBranchLookup = (answer: SonarResult<string> = { ok: true, value: 'master' }) => async (): Promise<SonarResult<string>> => answer;

export interface FakeSonar extends SonarClient {
  calls: string[];
}

export function analysisOf(revision: string): SonarResult<SonarAnalysis> {
  return { ok: true, value: { key: 'AX1', date: '2026-12-22T01:00:00+0000', revision, projectVersion: revision } };
}

export function fakeSonar(parts: FakeSonarParts = {}): FakeSonar {
  const calls: string[] = [];
  return {
    baseUrl: 'https://sonarcloud.io',
    calls,
    async analysisFor(projectKey, revision) {
      calls.push(`analysis ${projectKey} ${revision}`);
      const wanted = parts.analysis ?? analysisOf(revision);
      return typeof wanted === 'function' ? wanted() : wanted;
    },
    async gate(projectKey) {
      calls.push(`gate ${projectKey}`);
      return parts.gate ?? { ok: true, value: { status: 'OK', conditions: [], hasNewCodePeriod: true } };
    },
    async newIssues(projectKey) {
      calls.push(`issues ${projectKey}`);
      return parts.issues ?? { ok: true, value: { total: 0, issues: [] } };
    },
    async project(projectKey) {
      calls.push(`project ${projectKey}`);
      return { ok: true, value: { key: projectKey } };
    },
    async mainBranch() {
      return parts.mainBranch ?? { ok: true, value: 'master' };
    },
    projectUrl: (projectKey) => `https://sonarcloud.io/dashboard?id=${projectKey}`,
  };
}

/** A gate that failed the way SonarQube reports it: one broken condition. */
export const ERROR_GATE: SonarGate = {
  status: 'ERROR',
  hasNewCodePeriod: true,
  conditions: [
    { metric: 'new_reliability_rating', status: 'ERROR', actual: '3', threshold: '1', comparator: 'GT' },
    { metric: 'new_coverage', status: 'OK', actual: '95', threshold: '80', comparator: 'LT' },
  ],
};

export const ISSUES: SonarIssues = {
  total: 2,
  issues: [
    { rule: 'typescript:S1', severity: 'BLOCKER', type: 'BUG', path: 'src/lib.ts', line: 7, message: 'Fix this bug' },
    { rule: 'typescript:S2', severity: 'MINOR', type: 'CODE_SMELL', path: 'src/util.ts', message: 'Remove\nthis smell' },
  ],
};
