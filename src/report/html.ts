/** The morning report as one static HTML file: inline CSS, no scripts, readable on a phone. Every value is escaped. */
import type { ClusterEntry, MinimalReport, PatientEntry } from './minimal.ts';
import { dollars, groupClusters, rejectedOnlyBySonar, safeUrl, sonarOf, sonarText, strings, text, timelineLine, totalsLine } from './summary.ts';
import type { Row } from './summary.ts';
import { watchLines } from './watch.ts';

const CSS = 'body{font:16px/1.5 system-ui,sans-serif;margin:0 auto;max-width:48rem;padding:1rem;color:#1b1f23;background:#fff}h1{font-size:1.5rem}h2{font-size:1.25rem;border-bottom:1px solid #d0d7de;padding-top:1rem}h3{font-size:1rem}code{background:#f3f4f6;padding:0 .25rem;word-break:break-all}li{margin:.25rem 0;overflow-wrap:anywhere}.bad{color:#b42318}.ok{color:#067647}';

export function escapeHtml(value: unknown): string {
  return String(value).replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char] ?? char);
}

function link(url: string): string {
  const safe = safeUrl(url);
  return safe === undefined ? escapeHtml(url) : `<a href="${escapeHtml(safe)}">${escapeHtml(safe)}</a>`;
}

function rowItem(row: Row): string {
  const pr = row.prUrl === undefined ? '' : ` - ${link(row.prUrl)}`;
  const retries = row.cluster.status === 'deferred' && row.cluster.rateLimitRetries !== undefined ? ` [${escapeHtml(text(row.cluster.rateLimitRetries))} rate-limit retries]` : '';
  const only = rejectedOnlyBySonar(row.cluster);
  return `<li>${escapeHtml(row.repo)} <code>${escapeHtml(row.cluster.clusterId)}</code> ${escapeHtml(text(row.cluster.cls))}: ${escapeHtml(text(row.cluster.detail))}${only === undefined ? '' : ` [${escapeHtml(only)}]`}${retries}${pr}</li>`;
}

function group(title: string, rows: Row[], empty: string): string {
  return `<h3>${escapeHtml(title)}</h3><ul>${rows.length === 0 ? `<li>${escapeHtml(empty)}</li>` : rows.map(rowItem).join('')}</ul>`;
}

function sonarItem(cluster: ClusterEntry): string {
  const gate = sonarOf(cluster);
  return gate === undefined ? '' : `<li>SonarQube gate: ${escapeHtml(sonarText(gate))}${gate.url === undefined ? '' : ` - ${link(gate.url)}`}</li>`;
}

function patientHtml(patient: PatientEntry): string {
  const flaky = strings(patient.flaky?.flakyTests);
  const clusters = patient.clusters.map((cluster) => {
    const pr = patient.pullRequests.find((item) => item.clusterId === cluster.clusterId);
    const cls = cluster.status === 'accepted' ? 'ok' : 'bad';
    return `<li><code>${escapeHtml(cluster.clusterId)}</code> <b>${escapeHtml(text(cluster.cls))}</b> - <span class="${cls}">${escapeHtml(text(cluster.status))}</span>: ${escapeHtml(text(cluster.detail))}<ul><li>evidence: <code>${escapeHtml(text(cluster.evidence))}</code></li><li>tests: ${strings(cluster.tests).length}</li>${cluster.rateLimitRetries === undefined ? '' : `<li>rate-limit retries: ${escapeHtml(text(cluster.rateLimitRetries))}, cut-off sessions: ${strings(cluster.cutOffSessions).map((id) => `<code>${escapeHtml(id)}</code>`).join(', ') || 'none'}</li>`}<li>Tirion cost: ${dollars(cluster.costMicros)}${cluster.sessionId === undefined ? '' : `, session <code>${escapeHtml(text(cluster.sessionId))}</code>`}</li>${sonarItem(cluster)}${pr === undefined ? '' : `<li>draft PR: ${link(pr.url)}</li>`}</ul></li>`;
  });
  const failed = patient.failedSteps.map((item) => `<li class="bad">FAILED step ${escapeHtml(text(item.step))}: ${escapeHtml(text(item.error))}</li>`);
  const witness = patient.witness === undefined ? '' : `<li>Linux witness: run ${escapeHtml(text(patient.witness.runId))} ${escapeHtml(text(patient.witness.conclusion))}, windows-only ${escapeHtml(text(patient.witness.windowsOnly))}, fails everywhere ${escapeHtml(text(patient.witness.failsEverywhere))}</li>`;
  return `<h2>${escapeHtml(patient.repo)}</h2><ul><li>Commit: <code>${escapeHtml(text(patient.sha) || 'unknown')}</code></li><li>Windows run: ${escapeHtml(totalsLine(patient.intake))}</li>${witness}<li>Flaky tests: ${flaky.length}<ul>${flaky.map((item) => `<li><code>${escapeHtml(item)}</code></li>`).join('')}</ul></li></ul><h3>Clusters</h3><ul>${clusters.join('') || '<li>No cluster was repaired.</li>'}${failed.join('')}</ul>`;
}

export function renderHtml(report: MinimalReport): string {
  const groups = groupClusters(report);
  const timeline = report.timeline.map((event) => `<li>${escapeHtml(timelineLine(event))}</li>`).join('');
  const watch = report.watch === undefined ? '' : `<h2>Watch</h2><ul>${watchLines(report.watch).map((line) => `<li>${escapeHtml(line)}</li>`).join('')}</ul>`;
  const title = `WinShift morning report ${report.date}`;
  return `<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(title)}</title><style>${CSS}</style></head><body><h1>${escapeHtml(title)}</h1><p>${report.patients.length} patients, ${report.eventCount} events, Tirion cost ${dollars(report.tirionCostMicros)}.</p><h2>Summary</h2>${group('Fixed, proven on both platforms', groups.fixed, 'Nothing was fixed tonight.')}${group('Needs you', groups.needsHuman, 'Nothing needs you.')}${group('Deferred: rate-limited, retry next night', groups.deferred, 'Nothing was deferred.')}${group('Other results', groups.other, 'None.')}${report.patients.map(patientHtml).join('')}${watch}<h2>Timeline</h2><ul>${timeline}</ul></body></html>\n`;
}
