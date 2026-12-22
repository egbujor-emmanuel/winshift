/**
 * Group the deterministic, Windows-only failures by root cause, not by token. Every failure in `failures` is already
 * proven Windows-only by the same Witness run, so only the classification and the shape of the evidence decide.
 *
 * The key of a cluster is the class plus the evidence shape (see `shape.ts`): the profile directory, temp names, file
 * names, `#/json-pointer` fragments and URL encoding do not take part. The id is `c-` and a hash of exactly that
 * pair, so the same night re-run yields the same ids whatever the order of the input.
 *
 * An `OTHER` failure has no evidence of its own. It attaches to a classified cluster as `knock-on` (listed, never
 * counted as fixed unless it passes later), first match wins:
 *   1. the cluster has a failure in the same test file;
 *   2. the cluster has a failure in the same top-level `describe` block (the first `A > B > C` part of the title);
 *   3. exactly one classified cluster has failures in the same directory as the test file.
 * Only when nothing matches does it form an `OTHER` cluster, keyed on the first line of its message.
 *
 * A cluster is capped at 15 failing tests: a bigger one is split by test file, in sorted order (`split.ts`). The
 * first part keeps the id of the cluster, later parts hash the shape with their part number.
 *
 * The result lists classified clusters first, then `OTHER` clusters, each group sorted by id, so the Fixer meets the
 * clusters we understand before the ones we do not.
 */
import { createHash } from 'node:crypto';
import type { ClassifiedFailure } from '../intake/run.ts';
import type { FailureClass } from '../classify/rules.ts';
import { compareCodeUnits } from '../util/compare.ts';
import { redactProfile } from '../util/redact.ts';
import type { Redactor } from '../util/redact.ts';
import { evidenceShape, readableEvidence } from './shape.ts';
import { splitParts } from './split.ts';

export interface Cluster {
  /** `c-` and 12 hex digits of a SHA-256 of the class and the evidence shape. */
  id: string;
  cls: FailureClass;
  /** The evidence of the first failure, readable: URL-decoded, without the profile name, temp names starred. */
  evidence: string;
  /** The failures the cluster is about: these must pass for the cluster to count as fixed. */
  failures: ClassifiedFailure[];
  /** `OTHER` failures attached to the cluster, listed but not counted. */
  knockOn: ClassifiedFailure[];
  /** Test files of `failures` and `knockOn`, sorted. May be empty: see `byTitle`. */
  files: string[];
  /**
   * Some test of the cluster has no file in the runner's report. Rerun and judge the cluster by running the whole suite
   * once and looking at its test titles; never pass `files` to Intake (a missing `files` means the whole suite).
   */
  byTitle?: true;
}

export interface ClusterOptions {
  /** Removes the profile and temp directories from text; this machine's by default. */
  redact?: Redactor;
}

/** Backslashes to slashes, lower case, whitespace collapsed. */
export function normaliseEvidence(text: string): string {
  return text.replaceAll('\\', '/').replace(/\s+/g, ' ').trim().toLowerCase();
}

/** The id for a class and an evidence shape. */
export function clusterId(cls: FailureClass, shape: string): string {
  const hash = createHash('sha256').update(`${cls}\n${normaliseEvidence(shape)}`).digest('hex');
  return `c-${hash.slice(0, 12)}`;
}

interface Draft {
  id: string;
  cls: FailureClass;
  shape: string;
  evidence: string;
  failures: ClassifiedFailure[];
  knockOn: ClassifiedFailure[];
}

function firstLine(text: string): string {
  return text.split(/\r?\n/, 1)[0] ?? '';
}

function byFileThenTitle(a: ClassifiedFailure, b: ClassifiedFailure): number {
  return compareCodeUnits(a.file, b.file) || compareCodeUnits(a.title, b.title);
}

function describeOf(title: string): string | undefined {
  const parts = title.split(' > ');
  return parts.length > 1 ? parts[0] : undefined;
}

function dirOf(file: string): string {
  const slashed = file.replaceAll('\\', '/');
  return slashed.slice(0, Math.max(0, slashed.lastIndexOf('/')));
}

function addFailure(drafts: Map<string, Draft>, cls: FailureClass, rawEvidence: string, failure: ClassifiedFailure, redact: Redactor): void {
  const shape = evidenceShape(cls, rawEvidence, redact);
  const id = clusterId(cls, shape);
  const found = drafts.get(id);
  if (found === undefined) drafts.set(id, { id, cls, shape, evidence: readableEvidence(rawEvidence, redact), failures: [failure], knockOn: [] });
  else found.failures.push(failure);
}

interface Owners {
  byFile: Map<string, Draft>;
  byDescribe: Map<string, Draft>;
  byDir: Map<string, Set<Draft>>;
}

/** Who may take an `OTHER` failure; `drafts` are sorted, so the first draft to claim a key keeps it. */
function ownersOf(drafts: readonly Draft[]): Owners {
  const owners: Owners = { byFile: new Map(), byDescribe: new Map(), byDir: new Map() };
  for (const draft of drafts) {
    for (const failure of draft.failures) {
      if (failure.file === '') continue;
      if (!owners.byFile.has(failure.file)) owners.byFile.set(failure.file, draft);
      const block = describeOf(failure.title);
      if (block !== undefined && !owners.byDescribe.has(block)) owners.byDescribe.set(block, draft);
      const dir = dirOf(failure.file);
      owners.byDir.set(dir, (owners.byDir.get(dir) ?? new Set()).add(draft));
    }
  }
  return owners;
}

function ownerFor(failure: ClassifiedFailure, owners: Owners): Draft | undefined {
  if (failure.file === '') return undefined;
  const block = describeOf(failure.title);
  const sameDir = owners.byDir.get(dirOf(failure.file));
  const lone = sameDir?.size === 1 ? [...sameDir][0] : undefined;
  return owners.byFile.get(failure.file) ?? (block === undefined ? undefined : owners.byDescribe.get(block)) ?? lone;
}

function toClusters(draft: Draft): Cluster[] {
  const knockOn = [...draft.knockOn].sort(byFileThenTitle);
  return splitParts(draft.failures, knockOn).map((part, index) => {
    const tests = [...part.failures, ...part.knockOn];
    const files = new Set(tests.map((failure) => failure.file).filter((file) => file !== ''));
    const id = index === 0 ? draft.id : clusterId(draft.cls, `${draft.shape}\npart ${index + 1}`);
    const byTitle = tests.some((failure) => failure.file === '');
    return { id, cls: draft.cls, evidence: draft.evidence, failures: part.failures, knockOn: part.knockOn, files: [...files].sort(compareCodeUnits), ...(byTitle ? { byTitle: true as const } : {}) };
  });
}

function sortedDrafts(drafts: Map<string, Draft>): Draft[] {
  return [...drafts.values()].sort((a, b) => compareCodeUnits(a.id, b.id));
}

/** Cluster `failures`, which the caller has already narrowed to the deterministic Windows-only ones. */
export function clusterFailures(failures: readonly ClassifiedFailure[], options: ClusterOptions = {}): Cluster[] {
  const redact = options.redact ?? redactProfile;
  const classified = new Map<string, Draft>();
  const others: ClassifiedFailure[] = [];
  for (const failure of [...failures].sort(byFileThenTitle)) {
    const { cls, evidence } = failure.classification;
    if (cls === 'OTHER') others.push(failure);
    else addFailure(classified, cls, evidence, failure, redact);
  }
  const owners = ownersOf(sortedDrafts(classified));
  const leftovers = new Map<string, Draft>();
  for (const failure of others) {
    const owner = ownerFor(failure, owners);
    if (owner !== undefined) owner.knockOn.push(failure);
    else addFailure(leftovers, 'OTHER', firstLine(failure.message), failure, redact);
  }
  return [...sortedDrafts(classified), ...sortedDrafts(leftovers)].flatMap(toClusters);
}

/** Every test of the cluster, failures first. */
export function clusterTests(cluster: Cluster): ClassifiedFailure[] {
  return [...cluster.failures, ...cluster.knockOn];
}
