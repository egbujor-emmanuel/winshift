import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sonarJobFor } from '../../src/night/patient-steps.ts';
import type { PatientCtx } from '../../src/night/patient-steps.ts';

const BASE = 'a'.repeat(40);
const HEAD = 'b'.repeat(40);
const SONAR = { organization: 'egbujor-emmanuel', projectKey: 'egbujor-emmanuel_trash-cli' };

const MAIN = 'master';
const ctx = (sonar?: typeof SONAR): PatientCtx => ({ patient: { upstream: 'sindresorhus/trash-cli', ...(sonar === undefined ? {} : { sonar }) } }) as unknown as PatientCtx;

test('only the witness of a fix head of a patient with a SonarQube project gets the sonar job, with the main branch name', () => {
  assert.deepEqual(sonarJobFor(ctx(SONAR), HEAD, { clusterId: 'c-0123456789ab', baseSha: BASE }, MAIN), { ...SONAR, mainBranch: MAIN, baseRevision: BASE, revision: HEAD });
  assert.equal(sonarJobFor(ctx(SONAR), BASE, undefined, MAIN), undefined, 'the patient commit itself has none');
  assert.equal(sonarJobFor(ctx(), HEAD, { clusterId: 'c-0123456789ab', baseSha: BASE }, MAIN), undefined, 'a patient without a project has none');
  assert.equal(sonarJobFor(ctx(SONAR), HEAD, { clusterId: 'c-0123456789ab', baseSha: BASE }, undefined), undefined, 'no main branch, no job: the name is never guessed');
  assert.deepEqual(Object.keys(sonarJobFor(ctx(SONAR), HEAD, { clusterId: 'bad id', baseSha: BASE }, MAIN) ?? {}).sort(), ['baseRevision', 'mainBranch', 'organization', 'projectKey', 'revision'], 'no value derived from the cluster id reaches the workflow');
});
