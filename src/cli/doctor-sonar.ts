/**
 * The SonarQube checks of `winshift doctor`, one pair per patient that has a `sonar` project: the project exists, and the
 * fork has a secret named `SONAR_TOKEN`. Only the name of the secret is asked for (`GET .../actions/secrets/SONAR_TOKEN`
 * answers 200 or 404); its value cannot be read and is never needed.
 */
import type { Patient } from '../night/patients.ts';
import { tokenFromEnv } from '../witness/github.ts';
import { parseRepoName } from '../witness/repo-name.ts';
import type { Check, DoctorHost } from './doctor-checks.ts';

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The project exists: say which branch is its main branch, because the night's scan names it. */
async function mainBranchCheck(host: DoctorHost, projectKey: string, name: string): Promise<Check> {
  const branch = await host.sonar?.mainBranch(projectKey);
  if (branch === undefined) return { name, status: 'ok', required: true, detail: 'the project exists' };
  if (branch.ok) return { name, status: 'ok', required: true, detail: `the project exists, main branch ${branch.value}` };
  return { name, status: 'warn', required: false, detail: `the project exists, but its main branch could not be read: ${branch.kind}: ${branch.detail}` };
}

async function projectCheck(host: DoctorHost, projectKey: string): Promise<Check> {
  const name = `SonarQube ${projectKey}`;
  const found = await host.sonar?.project(projectKey);
  if (found === undefined) return { name, status: 'info', required: false, detail: 'not checked' };
  if (found.ok) return mainBranchCheck(host, projectKey, name);
  if (found.kind === 'not-found') return { name, status: 'MISSING', required: true, detail: `SonarQube Cloud has no public project ${projectKey} (HTTP 404)` };
  return { name, status: 'warn', required: false, detail: `could not check: ${found.kind}: ${found.detail}` };
}

async function secretCheck(host: DoctorHost, patient: Patient): Promise<Check> {
  const fork = `${patient.sonar?.organization ?? ''}/${parseRepoName(patient.upstream).repo}`;
  const name = `SONAR_TOKEN on ${fork}`;
  let token: string;
  try {
    token = tokenFromEnv(host.env);
  } catch (error) {
    return { name, status: 'warn', required: false, detail: `cannot check without a token: ${message(error)}` };
  }
  const client = host.github?.(token);
  if (client === undefined) return { name, status: 'info', required: false, detail: 'not checked' };
  const answer = await client.json('GET', `/repos/${fork}/actions/secrets/SONAR_TOKEN`);
  if (answer.ok) return { name, status: 'ok', required: true, detail: 'the fork has a secret named SONAR_TOKEN' };
  if (answer.kind === 'not-found') return { name, status: 'MISSING', required: true, detail: `${fork} has no secret named SONAR_TOKEN (HTTP 404): set it in the fork's Actions secrets` };
  return { name, status: 'warn', required: false, detail: `could not check: ${answer.kind}: ${answer.detail.slice(0, 120)}` };
}

/** The checks of every patient with a `sonar` project; none when the host reads no `patients.json`. */
export async function sonarChecks(host: DoctorHost): Promise<Check[]> {
  if (host.patients === undefined) return [];
  let patients: Patient[];
  try {
    patients = await host.patients();
  } catch (error) {
    return [{ name: 'patients.json', status: 'MISSING', required: true, detail: message(error) }];
  }
  const checks: Check[] = [];
  for (const patient of patients) {
    if (patient.sonar === undefined) continue;
    checks.push(await projectCheck(host, patient.sonar.projectKey), await secretCheck(host, patient));
  }
  return checks;
}
