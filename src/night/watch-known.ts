/**
 * What the watch knows of one patient between rounds: the upstream commit it last looked at and the Windows-only
 * clusters it follows (their test keys and the store that holds their outcome and draft PR). The base pass of the night
 * keeps its results in the patient's store; every later upstream commit is a pass of its own in the sub-store
 * `up-<sha>` of that store, so a pass killed in the middle resumes where it was.
 */
import { join } from 'node:path';
import type { Cluster } from '../diagnose/cluster.ts';
import { testKey } from '../witness/compare.ts';
import { isFullSha } from '../witness/repo-name.ts';
import { git } from '../witness/git.ts';
import type { Prepared } from './install.ts';
import { GIT_POLICY, netOf, withNetRetry } from './net-retry.ts';
import type { PatientCtx, WitnessStepResult } from './patient-steps.ts';
import { createStore } from './store.ts';
import type { Store } from './store.ts';

export interface KnownCluster {
  id: string;
  /** `testKey` of the Windows-only tests of the cluster. */
  keys: string[];
  /** `''` for the night's first pass, else the sub-store name of the upstream pass that found it. */
  scope: string;
}

export interface Known {
  /** The upstream commit the clusters were last compared with. */
  sha: string;
  clusters: KnownCluster[];
}

export function passScope(sha: string): string {
  return `up-${sha.slice(0, 12)}`;
}

export function scopeStore(ctx: PatientCtx, scope: string): Store {
  return scope === '' ? ctx.store : createStore(join(ctx.store.dir, scope));
}

/** The patient's context for a scope: its store and evidence folder (`''` is the night's first pass). */
export function scopeCtx(ctx: PatientCtx, scope: string): PatientCtx {
  return scope === '' ? ctx : { ...ctx, store: scopeStore(ctx, scope), evidenceDir: join(ctx.evidenceDir, scope) };
}

/** The patient as it is at upstream commit `sha`: its own store, evidence folder and pinned commit. */
export function passCtx(ctx: PatientCtx, sha: string): PatientCtx {
  return { ...scopeCtx(ctx, passScope(sha)), patient: { ...ctx.patient, sha } };
}

/** The clusters that have Windows-only tests, with those tests. */
export function knownClusters(clusters: readonly Cluster[], windowsOnly: readonly string[], scope: string): KnownCluster[] {
  const wanted = new Set(windowsOnly);
  const known: KnownCluster[] = [];
  for (const cluster of clusters) {
    const keys = cluster.failures.map(testKey).filter((key) => wanted.has(key));
    if (keys.length > 0) known.push({ id: cluster.id, keys, scope });
  }
  return known;
}

/** The known state of a patient: the stored one, else what the night's first pass found. `undefined` when it never got that far. */
export async function loadKnown(ctx: PatientCtx): Promise<Known | undefined> {
  const stored = await ctx.store.read<Known>('watch-known');
  if (stored !== undefined) return stored;
  const prepared = await ctx.store.read<Prepared>('prepare');
  if (prepared === undefined) return undefined;
  const found = await ctx.store.read<{ clusters?: Cluster[] }>('clusters');
  const witness = await ctx.store.read<WitnessStepResult | { skipped: string }>('witness');
  if (found?.clusters === undefined || witness === undefined || 'skipped' in witness) return { sha: prepared.sha, clusters: [] };
  return { sha: prepared.sha, clusters: knownClusters(found.clusters, witness.windowsOnly, '') };
}

/** The commit upstream's default branch is at, by `git ls-remote` (the absolute git and its stripped environment). */
export async function upstreamHead(ctx: PatientCtx): Promise<string> {
  const out = await withNetRetry(netOf(ctx.config), GIT_POLICY, { repo: ctx.patient.upstream, command: 'ls-remote' }, () => git(['ls-remote', 'origin', 'HEAD'], { cwd: ctx.repoDir }));
  const [sha] = out.split(/\s+/);
  if (!isFullSha(sha)) throw new Error(`git ls-remote printed ${JSON.stringify(out.slice(0, 100))}: expected a full commit SHA for HEAD`);
  return sha;
}

export interface Diff {
  /** Windows-only tests that no known cluster has. */
  newKeys: string[];
  /** Known tests that still fail. */
  unchanged: number;
  /** Clusters none of whose tests fails any more. */
  fixed: KnownCluster[];
  stillFailing: KnownCluster[];
}

/** Compare the known clusters with a new pass by test key: `failing` is every failing test of the pass, `windowsOnly` the Windows-only ones. */
export function diffPass(known: Known, failing: ReadonlySet<string>, windowsOnly: readonly string[]): Diff {
  const knownKeys = new Set(known.clusters.flatMap((cluster) => cluster.keys));
  const fixed = known.clusters.filter((cluster) => cluster.keys.every((key) => !failing.has(key)));
  return {
    newKeys: windowsOnly.filter((key) => !knownKeys.has(key)),
    unchanged: [...knownKeys].filter((key) => failing.has(key)).length,
    fixed,
    stillFailing: known.clusters.filter((cluster) => !fixed.includes(cluster)),
  };
}
