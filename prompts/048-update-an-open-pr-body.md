# 048: a later night pushes a new fix to an open draft PR, but the PR keeps the old description

The SonarQube night of 23 Dec repaired trash-cli cluster `c-e8a59203d3ee` again and pushed the accepted fix `7288bdf`
to `winshift/c-e8a59203d3ee` on our fork. That branch already had draft PR #1, opened by the 22 Dec night. `pullStep` in
`src/report/reporter.ts` finds the open PR and returns it unchanged, so PR #1 now shows the 23 Dec commit under the
22 Dec body: the old Tirion session, the old Linux witness run, and no SonarQube line. The 22 Dec night hit the same
path at 20:52 (a force-push to the same PR, body unchanged).

## Change

- `pullStep`: when an open PR from our branch exists, compose the title and body for the head just pushed (the same
  `input.compose(fork)` used for a new PR) and `PATCH /repos/{fork}/pulls/{number}` with `{ title, body }`. Leave the
  PR's draft state alone. Return `{ url, number, created: false, updated: true }`.
- When the PATCH fails, the step still returns the PR (`updated: false`) and the reason. The reporter logs it (the
  existing `pr.opened` event gets `updated=true|false`, and `updateError=<kind: detail>` when it failed). A failed
  update never fails the night and never opens a second PR.
- Keep every existing guard: `assertOwnFork` (or whatever the push and comment paths already call) must run before the
  PATCH, exactly as before a POST.
- Tests in `test/report/reporter.test.ts`, with the existing fake client:
  (a) an open PR exists: one PATCH to `/pulls/<n>` with the new title and body, no POST, result `created: false, updated: true`;
  (b) the PATCH answers 422: result `updated: false`, no throw, no POST;
  (c) no open PR: one POST as before, no PATCH.

## Rules

- Change only `src/report/reporter.ts`, the place that logs `pr.opened` if it is elsewhere, and
  `test/report/reporter.test.ts`.
- `npx tsc --noEmit -p .` passes. Run only `node --test test/report/reporter.test.ts`.
- Stage only the changed files, by name. Commit once with the message
  `fix: a later night that pushes a new fix to an open draft PR also updates its description`. No trailers.
