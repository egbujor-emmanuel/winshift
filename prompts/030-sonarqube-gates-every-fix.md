# 030: SonarQube gates every fix before a draft PR opens

Today the Inspector returns `sonar: 'not-run'` (`src/inspect/inspector.ts:46,172`). The PRD promised more: the Inspector waits for "the SonarQube Cloud analysis of the branch (quality gate must pass, read through the Web API). A failure goes back to Tirion with the evidence." The hackathon scores this directly: "agents also read SonarQube results … and act on them", and best of all, "Omega agents hand every code change to Tirion, and nothing gets merged until SonarQube passes it." Build it for real, against SonarQube Cloud (https://sonarcloud.io). Public forks get branch analysis.

## Setup that already exists (do not create anything remote)

- Public SonarQube Cloud projects in the organization `egbujor-emmanuel`, with keys `egbujor-emmanuel_json-schema` and `egbujor-emmanuel_trash-cli`. Their main branch is `main`. (KaotoIO/kaoto was dropped from `patients.json`; leave it out.)
- Each fork `egbujor-emmanuel/<repo>` will hold a repository secret `SONAR_TOKEN`. That secret is set by a person, outside this task. The code must never read, print or need its value; it only checks that the secret exists.

## Do

1. **`patients.json`**: add an optional `sonar: { "organization": "egbujor-emmanuel", "projectKey": "<key>" }` to each patient. Validate it at load: `organization` and `projectKey` match `/^[A-Za-z0-9_.:-]{1,200}$/`. Add it to the two real patients in `patients.json`. A patient without `sonar` behaves exactly as today: the check is `skipped` with the detail "no SonarQube project configured". The e2e fixtures need no change.
2. **What SonarQube Cloud supports here (checked against the live API on 2026-12-22).** SonarQube Cloud ignores `sonar.newCode.referenceBranch` and rejects a `reference_branch` new-code type. Its new code is `previous_version`: the code that changed since the last analysis with a different `sonar.projectVersion`. So **new code for a fix is set by analysing twice on the same SonarQube branch**:
   - first the patient commit, with `sonar.projectVersion=<patient sha>`;
   - then the fix head, with `sonar.projectVersion=<fix head sha>`.

   The second analysis's new code is then exactly the fix's diff against the patient commit. The same holds in every fix round, because each round analyses the patient commit again before the new head. Do not use `sonar.newCode.referenceBranch` or `sonar.pullrequest.*`.
3. **Witness workflow: a separate `sonar` job.** In `src/witness/workflow.ts`, `WorkflowInput` gains `sonar?: { organization, projectKey, branch, baseRevision, revision }`. When it is set, `renderWorkflow` emits a second job `sonar` that runs beside `witness`:
   - it runs on `ubuntu-latest` with `timeout-minutes: 40` and `permissions: contents: read`;
   - it checks out the fix head with `fetch-depth: 0`, pinned to the same `actions/checkout` SHA the file already uses;
   - it **never runs the patient's code**: no install, no tests, no scripts.

   Its steps, in order:
   1. `git checkout --detach <baseRevision>`;
   2. a scan with `SonarSource/sonarqube-scan-action@df8fcbf68e4d0aa897a60b23717c13dec6bfe079 # v9.0.0`, with `env: SONAR_TOKEN: ${{ secrets.SONAR_TOKEN }}` and args `-Dsonar.organization=… -Dsonar.projectKey=… -Dsonar.branch.name=<branch> -Dsonar.projectVersion=<baseRevision> -Dsonar.scm.revision=<baseRevision> -Dsonar.qualitygate.wait=false`;
   3. `git checkout --detach <revision>`;
   4. the same scan with `-Dsonar.projectVersion=<revision> -Dsonar.scm.revision=<revision>`.

   Command-line args override any `sonar-project.properties` the patient has. Every value goes through `refuseUnsafe` / `shellQuote` as the other inputs do. `branch` uses the allowlist `/^[A-Za-z0-9._\/-]{1,200}$/`, and both revisions must be full SHAs.
   - Which pushes get the job: only the witness push of a **fix commit**, with `branch: winshift/<cluster-id>` (the PR branch name from `fixBranchName`), `baseRevision` = the patient commit and `revision` = the fix head. The witness push of the patient commit itself gets no `sonar` job.
   - Thread this through the code that renders the workflow for a witness push (find it from `src/witness/witness.ts` and `src/witness/branch.ts`).
4. **Sonar client** `src/sonar/client.ts`: anonymous GETs to the SonarQube Cloud Web API (public projects need no token). The base URL defaults to `https://sonarcloud.io` and can be overridden for tests. It uses `fetch` with a timeout, and network failures are retried after 30, 60 and 120 s like `src/witness/runs.ts` does. Typed results, never throws on HTTP errors.
   - `analysisFor(projectKey, branch, revision)` polls `GET /api/project_analyses/search?project=&branch=&ps=20` until an analysis whose `revision` equals the commit appears. It uses the night's clock and a deadline (default 25 min) and never sleeps past the stop time.
   - `gate(projectKey, branch)` calls `GET /api/qualitygates/project_status?projectKey=&branch=` and returns the status with each condition's metric, actual value, threshold and status.
   - `newIssues(projectKey, branch)` calls `GET /api/issues/search?componentKeys=&branch=&inNewCodePeriod=true&resolved=false&ps=100` and returns rule, severity, type, `component` reduced to its path, line and message.
   - A Windows-safe `projectUrl(projectKey, branch)` for links.
5. **Inspector check `sonar`.** Add `'sonar'` to `CheckName`. It runs after `linux-witness` passes; that same witness push started the analysis.
   - It **passes** when the analysis of `headSha` exists and the gate is `OK`. The detail reads, for example, `quality gate OK on winshift/c-…, 0 new issues`.
   - It **fails** when the gate is `ERROR`. Its problems are the failed conditions (`new_reliability_rating 3 > 1`, …) plus one line per new issue: `<rule> <severity> <path>:<line> <message>`. These problems go back to Tirion in the next fix round, through the existing findings loop, so Tirion fixes what SonarQube found.
   - It also **fails**, with a clear detail, when no analysis appears before the deadline (for example the fork has no `SONAR_TOKEN`).
   - It writes `sonar.json` (analysis, gate, issues) into the check's evidence folder.
   - `accepted` now needs every check that is not `skipped` to pass. Replace `sonar: 'not-run'` in `Inspection` with the gate summary `{ status: 'passed' | 'failed' | 'skipped', url?: string }`.
6. **Reporter, morning report and events.**
   - The PR body's checks list gets the `sonar` line with the dashboard link.
   - `report.md`, `report.html` and `report.json` show the gate per cluster.
   - Log `sonar.gate` with `{ repo, clusterId, branch, status, newIssues }` each time the gate is read.
   - A cluster rejected only by SonarQube says so in "Needs you".
7. **`winshift doctor`**: for each patient with `sonar`, check that the project exists (`GET /api/components/show?component=<key>`) and that the fork has a secret named `SONAR_TOKEN` (`GET /repos/<fork>/actions/secrets/SONAR_TOKEN` with `GITHUB_TOKEN`, where 200 is ok and 404 is a clear error). Only the name is read, never the value.

## Tests (node:test, a local fake HTTP server or stubbed fetch, no network)

- `renderWorkflow` with `sonar` set: the `sonar` job exists, uses the pinned action, passes the args, has no install or test step, and refuses an unsafe projectKey, branch or revision. Without `sonar`, the output is unchanged (snapshot).
- Sonar client: an analysis that appears on the third poll is found; one that never appears returns a timeout at the deadline; a network failure is retried; HTTP 404 is a typed error.
- Inspector: gate OK passes; gate ERROR fails with condition and issue problems; a missing analysis fails; a patient without `sonar` is `skipped`, and acceptance is unchanged in that case.
- The findings of a failed sonar check reach the next Tirion round (stub Tirion and inspect its prompt).
- The PR body and report include the sonar line.

## Rules

- A real night is running from this tree. Do not run `winshift night`, `winshift resume`, `winshift doctor` against the real patients, or anything else that touches `.winshift/` or `runs/`.
- No network in tests. Do not create SonarQube projects, tokens or GitHub secrets.
- Run only the test files you touch or add, one glob at a time. The full suite is run for you afterwards.
- Run `npm run typecheck`.
- Commit with exactly this message: `feat: SonarQube gates every fix before a draft PR opens`. No Co-Authored-By trailer.
