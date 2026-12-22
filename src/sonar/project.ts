/** The `sonar` entry of a patient in `patients.json`, and the allowlists every SonarQube value must pass before it is used. */

export interface SonarProject {
  organization: string;
  projectKey: string;
}

/** Organization and project key: letters, digits and `_ . : -`. */
export const SONAR_NAME = /^[A-Za-z0-9_.:-]{1,200}$/;
/** A branch name: letters, digits and `. _ / -`. */
export const SONAR_BRANCH = /^[A-Za-z0-9._/-]{1,200}$/;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nameOf(entry: Record<string, unknown>, field: keyof SonarProject, where: string): string {
  const value = entry[field];
  if (typeof value !== 'string' || !SONAR_NAME.test(value)) throw new Error(`${where}.${field} must match ${SONAR_NAME.source}`);
  return value;
}

/** Validate the `sonar` field of a patient; throws one `Error` that names the field. */
export function parseSonarProject(value: unknown, where: string): SonarProject {
  if (!isObject(value)) throw new Error(`${where} must be an object like { "organization": "...", "projectKey": "..." }`);
  for (const name of Object.keys(value)) {
    if (name !== 'organization' && name !== 'projectKey') throw new Error(`${where} has an unknown field ${JSON.stringify(name)}: use organization and projectKey`);
  }
  return { organization: nameOf(value, 'organization', where), projectKey: nameOf(value, 'projectKey', where) };
}
