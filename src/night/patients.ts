/**
 * `patients.json`: `[{ "upstream": "owner/repo", "sha"?: "<40 hex>", "notes"?: "text", "installScripts"?: true }]`, validated with
 * clear messages. `installScripts` lets the patient's own install scripts run; the default is that they do not.
 * `packageDir` (monorepos) names the package, relative to the repository, whose tests are run.
 * `sonar` (`{ organization, projectKey }`) names the SonarQube Cloud project that gates the fixes of the patient.
 */
import { readFile } from 'node:fs/promises';
import { packageDirProblem } from '../intake/package-dir.ts';
import { parseSonarProject } from '../sonar/project.ts';
import type { SonarProject } from '../sonar/project.ts';
import { isFullSha, parseRepoName } from '../witness/repo-name.ts';

export interface Patient {
  upstream: string;
  sha?: string;
  notes?: string;
  installScripts?: boolean;
  /** Monorepo: the package whose tests are run, a relative POSIX path inside the repository. */
  packageDir?: string;
  /** The SonarQube Cloud project that gates this patient's fixes; without it the `sonar` check is skipped. */
  sonar?: SonarProject;
}

const KNOWN = new Set(['upstream', 'sha', 'notes', 'installScripts', 'packageDir', 'sonar']);
const MAX_PATIENTS = 200;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseEntry(entry: unknown, where: string): Patient {
  if (!isObject(entry)) throw new Error(`${where} must be an object like { "upstream": "owner/repo" }`);
  for (const name of Object.keys(entry)) {
    if (!KNOWN.has(name)) throw new Error(`${where} has an unknown field ${JSON.stringify(name)}: use upstream, sha, notes, installScripts, packageDir and sonar`);
  }
  let upstream: string;
  try {
    upstream = parseRepoName(entry.upstream).fullName;
  } catch (error) {
    throw new Error(`${where}.upstream: ${error instanceof Error ? error.message : String(error)}`);
  }
  const patient: Patient = { upstream };
  if (entry.sha !== undefined) {
    if (!isFullSha(entry.sha)) throw new Error(`${where}.sha must be a full 40-character lowercase commit SHA`);
    patient.sha = entry.sha;
  }
  if (entry.notes !== undefined) {
    if (typeof entry.notes !== 'string') throw new Error(`${where}.notes must be a string`);
    patient.notes = entry.notes;
  }
  if (entry.installScripts !== undefined) {
    if (typeof entry.installScripts !== 'boolean') throw new Error(`${where}.installScripts must be true or false`);
    patient.installScripts = entry.installScripts;
  }
  if (entry.packageDir !== undefined) {
    const problem = packageDirProblem(entry.packageDir);
    if (problem !== undefined) throw new Error(`${where}.packageDir ${problem}`);
    patient.packageDir = entry.packageDir as string;
  }
  if (entry.sonar !== undefined) patient.sonar = parseSonarProject(entry.sonar, `${where}.sonar`);
  return patient;
}

/** Validate parsed JSON; throws one `Error` that names the entry and the field. */
export function parsePatients(value: unknown, source = 'patients.json'): Patient[] {
  if (!Array.isArray(value)) throw new Error(`${source} must hold a JSON array of patients`);
  if (value.length === 0) throw new Error(`${source} lists no patient`);
  if (value.length > MAX_PATIENTS) throw new Error(`${source} lists ${value.length} patients; the limit is ${MAX_PATIENTS}`);
  const patients = value.map((entry, index) => parseEntry(entry, `${source}[${index}]`));
  const seen = new Set<string>();
  for (const patient of patients) {
    const key = patient.upstream.toLowerCase();
    if (seen.has(key)) throw new Error(`${source} lists ${patient.upstream} twice`);
    seen.add(key);
  }
  return patients;
}

export async function loadPatients(file: string): Promise<Patient[]> {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (error) {
    throw new Error(`cannot read ${file}: ${error instanceof Error ? error.message : String(error)}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error(`${file} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
  return parsePatients(parsed, file);
}
