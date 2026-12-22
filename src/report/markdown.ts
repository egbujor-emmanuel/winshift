/** The morning report as Markdown, rendered from the report data only. */
import type { MinimalReport, PatientEntry } from './minimal.ts';
import { dollars, groupClusters, rejectedOnlyBySonar, sonarOf, sonarText, strings, text, timelineLine, totalsLine } from './summary.ts';
import type { Row } from './summary.ts';
import { watchLines } from './watch.ts';

function code(value: unknown): string {
  return `\`${text(value).replaceAll('`', "'")}\``;
}

function rowLine(row: Row): string {
  const { cluster } = row;
  const link = row.prUrl === undefined ? '' : ` - ${row.prUrl}`;
  const retries = cluster.status === 'deferred' && cluster.rateLimitRetries !== undefined ? ` [${text(cluster.rateLimitRetries)} rate-limit retries]` : '';
  const only = rejectedOnlyBySonar(cluster);
  return `- ${row.repo} ${code(cluster.clusterId)} ${text(cluster.cls)}: ${text(cluster.detail)}${only === undefined ? '' : ` [${only}]`}${retries}${link}`;
}

function section(title: string, rows: Row[], empty: string): string[] {
  return [`### ${title}`, '', ...(rows.length === 0 ? [empty] : rows.map(rowLine)), ''];
}

function patientLines(patient: PatientEntry): string[] {
  const lines = [`## ${patient.repo}`, '', `- Commit: ${patient.sha === undefined ? 'unknown' : code(patient.sha)}`, `- Windows run: ${totalsLine(patient.intake)}`];
  const flaky = strings(patient.flaky?.flakyTests);
  lines.push(`- Flaky tests: ${flaky.length}${text(patient.flaky?.flaky) !== '' && flaky.length === 0 ? ` (${text(patient.flaky?.flaky)})` : ''}`, ...flaky.map((item) => `  - ${code(item)}`));
  if (patient.witness !== undefined) lines.push(`- Linux witness: run ${text(patient.witness.runId)} ${text(patient.witness.conclusion)}, windows-only ${text(patient.witness.windowsOnly)}, fails everywhere ${text(patient.witness.failsEverywhere)}`);
  lines.push('', '### Clusters', '');
  if (patient.clusters.length === 0) lines.push('No cluster was repaired.');
  for (const cluster of patient.clusters) {
    const pr = patient.pullRequests.find((item) => item.clusterId === cluster.clusterId);
    lines.push(`- ${code(cluster.clusterId)} **${text(cluster.cls)}** - ${text(cluster.status)}: ${text(cluster.detail)}`, `  - evidence: ${code(cluster.evidence)}`, `  - tests: ${strings(cluster.tests).length}`, `  - Tirion cost: ${dollars(cluster.costMicros)}${cluster.sessionId === undefined ? '' : `, session ${code(cluster.sessionId)}`}`);
    if (cluster.rateLimitRetries !== undefined) lines.push(`  - rate-limit retries: ${text(cluster.rateLimitRetries)}, cut-off sessions: ${strings(cluster.cutOffSessions).map(code).join(', ') || 'none'}`);
    const gate = sonarOf(cluster);
    if (gate !== undefined) lines.push(`  - SonarQube gate: ${sonarText(gate)}${gate.url === undefined ? '' : ` - ${gate.url}`}`);
    if (pr !== undefined) lines.push(`  - draft PR: ${pr.url}`);
  }
  for (const failure of patient.failedSteps) lines.push(`- FAILED step ${text(failure.step)}: ${text(failure.error)}`);
  return [...lines, ''];
}

export function renderMarkdown(report: MinimalReport): string {
  const groups = groupClusters(report);
  const lines = [`# WinShift morning report ${report.date}`, '', `${report.patients.length} patients, ${report.eventCount} events, Tirion cost ${dollars(report.tirionCostMicros)}.`, '', '## Summary', ''];
  lines.push(...section('Fixed, proven on both platforms', groups.fixed, 'Nothing was fixed tonight.'));
  lines.push(...section('Needs you', groups.needsHuman, 'Nothing needs you.'));
  lines.push(...section('Deferred: rate-limited, retry next night', groups.deferred, 'Nothing was deferred.'));
  lines.push(...section('Other results', groups.other, 'None.'));
  for (const patient of report.patients) lines.push(...patientLines(patient));
  if (report.watch !== undefined) lines.push('## Watch', '', ...watchLines(report.watch).map((line) => `- ${line}`), '');
  lines.push('## Timeline', '', ...report.timeline.map((event) => `- ${timelineLine(event)}`), '');
  return lines.join('\n');
}
