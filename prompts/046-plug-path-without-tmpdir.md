# 046: SonarQube Cloud flags the plug demo's use of TMPDIR (typescript S5443)

SonarQube Cloud's automatic analysis of `5fc240c` reports a new vulnerability, and the project's gate fails on
`new_security_rating`:

    typescript:S5443 scripts/pull-the-plug.ts:64 Make sure publicly writable directories are used safely here.

Line 64 is the default parameter of `shellPath` (prompt 044): `tmpdirVar: string | undefined = process.env.TMPDIR`. The
value is only used to choose how the printed command spells the temp folder, but the code should not read `TMPDIR`
at all: the shell can make that choice itself.

## Change

- `shellPath(dir, tmp, platform)` loses its fourth parameter and never reads `process.env`.
- On Windows it stays `$env:TEMP\...`.
- Elsewhere it prints `${TMPDIR:-/tmp}/...`: the shell expands it to `$TMPDIR` when that is set and to `/tmp` when it
  is not, which is what `os.tmpdir()` does too. The command is printed inside double quotes, where this expansion works
  in bash, zsh and sh.
- Update `test/scripts/pull-the-plug-path.test.ts`: the two TMPDIR cases become one case expecting
  `${TMPDIR:-/tmp}/winshift-plug-1/work/runs/d`; keep the Windows case and the "outside the temp folder" cases.

## Rules

- Change only `scripts/pull-the-plug.ts` and `test/scripts/pull-the-plug-path.test.ts`.
- `npx tsc --noEmit -p .` passes. Run only `node --test test/scripts/pull-the-plug-path.test.ts`.
- Stage only those two files, by name. Commit once with the message
  `fix: the plug demo leaves TMPDIR to the shell (SonarQube S5443)`. No trailers.

---

# Part 2 (second commit): the scanner must put the analysis on the main branch

A real short night with the `sonar` check on (trash-cli, 23 Dec, 11:18 UTC) showed that 045 is not enough. The fork's
witness run `51320561476` ran the `sonar` job successfully, but SonarQube Cloud filed both analyses under a branch named
`winshift/witness/1b7cd3c`, and the main branch (`master`) still has no analysis:

    GET /api/project_branches/list?project=egbujor-emmanuel_trash-cli
    master (isMain) - no analysis; winshift/c-e8a59203d3ee; winshift/witness/1b7cd3c

The scanner in GitHub Actions reads the branch from the CI environment (`GITHUB_REF`) when `sonar.branch.name` is not
given. So the Inspector waited for an analysis on main that never came. Give the scanner the main branch's own name
explicitly; an analysis whose `sonar.branch.name` is the main branch's name goes on the main branch.

## Change

- `SonarClient.mainBranch(projectKey, until?)`: `GET /api/project_branches/list?project=<key>` (public, no token
  needed; the free plan serves it), returns the `name` of the branch with `isMain: true`. Validate it against
  `SONAR_BRANCH` (`src/sonar/project.ts`); an answer without a valid main branch is an `invalid-response` error.
- `SonarJobInput` gets `mainBranch: string`, validated with `SONAR_BRANCH` in `assertSonar`. `scanStep` passes
  `-Dsonar.branch.name=<mainBranch>` again (it is now always the main branch's name, never a fix branch).
- The night looks the name up once per patient, before the first witness of a fix head, with the patient's SonarQube
  client (see `sonarInspect` in `src/night/patient-flow.ts` and `sonarJobFor` in `src/night/patient-steps.ts`; the
  witness closure may become async). If the lookup fails, the witness of that fix head runs without the `sonar` job and
  the Inspector's `sonar` check fails with `could not read the main branch of <projectKey>: <kind>: <detail>`; it never
  falls back to a guessed name.
- `winshift doctor`: the existing "SonarQube <key>" check also reports the main branch name (`the project exists, main
  branch master`).
- README, the `sonar` check's numbered list, step 1: add that the job passes the main branch's own name as
  `sonar.branch.name`, because the scanner otherwise takes the branch from CI.

## Tests

- Client: `mainBranch` returns `master` from a fake answer; rejects an answer with no `isMain` branch or an invalid
  name.
- Workflow: `-Dsonar.branch.name=master` is in both scan steps; an invalid `mainBranch` is refused.
- `test/night/sonar-job.test.ts`, `test/night/sonar.e2e.test.ts`, `test/inspect/inspector.test.ts`: update to the new
  shape; add one case where the lookup fails and the check fails with the message above.

## Rules for part 2

- Change only `src/sonar/client.ts`, `src/witness/workflow.ts`, `src/night/patient-steps.ts`,
  `src/night/patient-flow.ts`, `src/cli/doctor-checks.ts`, their tests and fakes, and that README step.
- `npx tsc --noEmit -p .` passes. Run only the affected test files, one at a time. Do NOT run the whole suite.
- Stage only the files you changed, by name. Commit with the message
  `fix: the SonarQube scan names the main branch, so CI cannot file it under the witness branch`. No trailers.
- Do part 1 first and commit it, then part 2.
