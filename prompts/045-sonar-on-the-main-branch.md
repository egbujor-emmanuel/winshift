# 045: the Inspector's SonarQube check reads the main branch, so it works on the free plan

The Inspector's `sonar` check (`src/inspect/sonar-check.ts`) was off for the whole 6-hour night. The witness workflow's
`sonar` job analyses the patient commit and then the fix head on a SonarQube **branch** named after the fix branch, and
the check reads that branch's gate. SonarQube Cloud's free organisation plan analyses branches but refuses to serve
their results:

    GET /api/qualitygates/project_status?projectKey=egbujor-emmanuel_trash-cli&branch=winshift/c-e8a59203d3ee
    {"errors":[{"msg":"Organization is not allowed to access data from non main branches."}]}

It does serve the **main** branch. Each patient fork has its own SonarQube project that exists only for WinShift
(`egbujor-emmanuel_json-schema`, `egbujor-emmanuel_trash-cli`), and both define new code as `previous_version`
(`sonar.leak.period.type=previous_version`). So: analyse the patient commit on the main branch with
`sonar.projectVersion=<patient sha>`, then the fix head on the main branch with `sonar.projectVersion=<fix sha>`. The
second analysis's new code is exactly the fix's diff, and its gate and new issues can be read without any branch
parameter.

## 1. The workflow (`src/witness/workflow.ts`)

- `SonarJobInput` loses `branch`. `scanStep` no longer passes `-Dsonar.branch.name`; it keeps
  `-Dsonar.projectVersion=<revision>`, `-Dsonar.scm.revision=<revision>` and `-Dsonar.qualitygate.wait=false`.
- The pair of scans must never interleave with another witness run's pair on the same project (the main branch is
  shared). Give the `sonar` job `concurrency: { group: 'winshift-sonar-<projectKey>', cancel-in-progress: false }`.
  Check how the workflow renderer writes YAML and add it the same way, validated like the other values.
- Update the doc comment that says "on the same SonarQube branch", and every caller that passed `branch`.

## 2. The client (`src/sonar/client.ts`)

- `analysisFor`, `gate` and `newIssues` read the main branch: no `branch` parameter in the request. Keep the method
  names; drop the `branch` argument (update the interface, the implementation, every caller and the test fakes).
- `analysisFor` waits until the **newest** analysis listed for the project (the first of `project_analyses/search`,
  which is newest first) has `revision === <fix head>`. If the fix head is listed but is no longer the newest, another
  analysis has replaced it on main: return a `SonarError` of kind `http` with the detail
  `the main branch moved on past <sha7>: its gate no longer describes this fix`, so the check fails clearly instead of
  reading someone else's gate.
- `projectUrl(projectKey)` with no branch.

## 3. The check (`src/inspect/sonar-check.ts`)

- Read the main branch as above. Every message that said `on <branch>` now says `on main at <sha7>`.
- The `sonar.gate` event keeps its fields but replaces `branch` with `revision: <fix head sha>`.
- Everything else stays: a failed gate goes back to Tirion as problems (failed conditions, then one line per new issue).

## 4. README

In "Tirion and SonarQube", the numbered list that explains the `sonar` check: say that both analyses run on the main
branch of a SonarQube project that exists only for the patient's fork, with `sonar.projectVersion` set to each commit,
so the fix's analysis has exactly the fix as new code; and say why (the free plan does not serve branch results; quote
the error once). Change nothing else in the README.

## Tests

- Update `test/witness/workflow.test.ts`, `test/inspect/sonar-check.test.ts`, `test/inspect/sonar-findings.test.ts`, and
  any client test, to the new shape. Add tests for: the workflow has no `sonar.branch.name` and has the concurrency
  group; `analysisFor` fails with "moved on" when a newer analysis than the fix head is first in the list; the requests
  carry no `branch` parameter.
- `test/night/sonar.e2e.test.ts` (the fake-GitHub/fake-SonarQube night) must pass with the new shape.

## Rules

- Change only `src/witness/workflow.ts`, `src/sonar/client.ts`, `src/inspect/sonar-check.ts`, the callers that must
  change to compile, their tests and fakes, and that README list. Do NOT touch `web/`, `src/view/`, `runs/`.
- `npx tsc --noEmit -p .` passes. Run only the affected test files, one at a time. Do NOT run the whole suite.
- Stage only the files you changed, by name (`git add -- <file> ...`), never `git add -A` or `git add .`: other work
  is in progress in this tree.
- Commit once, with the message `feat: the SonarQube check reads the main branch, so the free plan serves it`. No
  trailers.
