/**
 * Group the deterministic, Windows-only failures by root cause. Two failures share a cluster when they have the same
 * class and the same evidence once separators and case are normalised. The id is a hash of exactly that pair, so the
 * same night re-run yields the same ids. An `OTHER` failure has no evidence of its own: if a classified failure sits
 * in the same test file it joins that cluster as `knock-on` (listed, never counted as fixed unless it passes later);
 * otherwise it is clustered on the first line of its message.
 */
import { createHash } from 'node:crypto';
import type { ClassifiedFailure } from '../intake/run.ts';
import type { FailureClass } from '../classify/rules.ts';
import { compareCodeUnits } from '../util/compare.ts';

export interface Cluster {
  /** `c-` and 12 hex digits of a SHA-256 of the class and the normalised evidence. */
  id: string;
  cls: FailureClass;
  /** The evidence as the classifier printed it, from the first failure of the cluster. */
  evidence: string;
  /** The failures the cluster is about: these must pass for the cluster to count as fixed. */
  failures: ClassifiedFailure[];
  /** `OTHER` failures from the same files, listed but not counted. */
  knockOn: ClassifiedFailure[];
  /** Test files of `failures` and `knockOn`, sorted. */
  files: string[];
}

/** Backslashes to slashes, lower case, whitespace collapsed. */
export function normaliseEvidence(text: string): string {
  return text.replaceAll('\\', '/').replace(/\s+/g, ' ').trim().toLowerCase();
}

export function clusterId(cls: FailureClass, evidence: string): string {
  const hash = createHash('sha256').update(`${cls}\n${normaliseEvidence(evidence)}`).digest('hex');
  return `c-${hash.slice(0, 12)}`;
}

function firstLine(text: string): string {
  return text.split(/\r?\n/, 1)[0] ?? '';
}

/** The evidence a failure is clustered on. */
function evidenceOf(failure: ClassifiedFailure): string {
  const { cls, evidence } = failure.classification;
  return cls === 'OTHER' ? firstLine(failure.message) : evidence;
}

function byFile(clusters: Iterable<Cluster>): Map<string, Cluster> {
  const owners = new Map<string, Cluster>();
  for (const cluster of clusters) {
    if (cluster.cls === 'OTHER') continue;
    for (const failure of cluster.failures) if (failure.file !== '' && !owners.has(failure.file)) owners.set(failure.file, cluster);
  }
  return owners;
}

function finish(cluster: Cluster): Cluster {
  const files = new Set([...cluster.failures, ...cluster.knockOn].map((failure) => failure.file).filter((file) => file !== ''));
  return { ...cluster, files: [...files].sort(compareCodeUnits) };
}

/** Cluster `failures`, which the caller has already narrowed to the deterministic Windows-only ones. Sorted by id. */
export function clusterFailures(failures: readonly ClassifiedFailure[]): Cluster[] {
  const clusters = new Map<string, Cluster>();
  const others: ClassifiedFailure[] = [];
  for (const failure of failures) {
    if (failure.classification.cls === 'OTHER') {
      others.push(failure);
      continue;
    }
    const evidence = failure.classification.evidence;
    const id = clusterId(failure.classification.cls, evidence);
    const found = clusters.get(id);
    if (found === undefined) clusters.set(id, { id, cls: failure.classification.cls, evidence, failures: [failure], knockOn: [], files: [] });
    else found.failures.push(failure);
  }
  const owners = byFile(clusters.values());
  for (const failure of others) {
    const owner = failure.file === '' ? undefined : owners.get(failure.file);
    if (owner !== undefined) {
      owner.knockOn.push(failure);
      continue;
    }
    const evidence = evidenceOf(failure);
    const id = clusterId('OTHER', evidence);
    const found = clusters.get(id);
    if (found === undefined) clusters.set(id, { id, cls: 'OTHER', evidence, failures: [failure], knockOn: [], files: [] });
    else found.failures.push(failure);
  }
  return [...clusters.values()].map(finish).sort((a, b) => compareCodeUnits(a.id, b.id));
}

/** Every test of the cluster, failures first. */
export function clusterTests(cluster: Cluster): ClassifiedFailure[] {
  return [...cluster.failures, ...cluster.knockOn];
}
