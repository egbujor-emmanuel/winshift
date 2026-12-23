# 047: the sonar check rejects a fix for issues that were in the patient before it

The second live SonarQube night (trash-cli, 2026-12-23) rejected a correct fix twice. Round 0 changed only `cli.js`, and
the check failed with three "new issues", all in files the fix never touched:

    text:S8564 MAJOR package.json  Dependency versions are not predictable if the lock file ... is missing.
    githubactions:S6505 MAJOR .github/workflows/main.yml:20  Omitting "--ignore-scripts" allows lifecycle scripts ...
    githubactions:S8543 MAJOR .github/workflows/main.yml:20  Using dependencies without locking resolved versions ...

The cause, read from the SonarQube Web API of `egbujor-emmanuel_trash-cli` (two analyses on main, base `aa34e93`
then fix `090c567`, each with a VERSION event):

    /api/qualitygates/project_status  -> {"projectStatus":{"status":"NONE","conditions":[],"periods":[]}}
    /api/issues/search?...inNewCodePeriod=true -> the same 2 issues as without the filter, with
        "creationDate":"2021-01-01T13:00:56+0000" (main.yml:20) and "creationDate":"2026-02-02T05:21:10+0000" (package.json)

SonarQube computed no new-code period for this project, so it computed no gate (`NONE`), and `inNewCodePeriod=true`
filtered nothing: every open issue of the patient came back as "new". SonarQube dates an issue by SCM blame, so an
issue on a line the fix wrote is dated at the fix commit. The issues above are dated years before the patient commit.

## Change

1. `src/sonar/parse.ts`: `SonarIssue` keeps `creationDate` (optional string, as SonarQube sends it). `SonarGate` keeps
   `hasNewCodePeriod: boolean` (true when `projectStatus.periods` or the older `projectStatus.period` is present and
   non-empty).
2. The Inspector passes the patient commit (`baseSha`, the `input.sha` it already has) and that commit's committer date
   (ISO, from `git show -s --format=%cI <sha>` in the patient checkout, the way the Inspector already runs git) into
   `sonarStep` through `SonarRequest`. If the date cannot be read, the check fails with that reason; it never guesses.
3. `src/inspect/sonar-check.ts`, `runCheck`:
   - Gate `OK` or `ERROR` (or any status other than `NONE`) is handled exactly as today.
   - Gate `NONE` without a new-code period: the issues SonarQube returned are not new code. Count as new only the issues
     whose `creationDate` is later than the patient commit's date; an issue without a `creationDate` counts as new.
     - None left: the check **passes**, with the detail
       `no quality gate on main at <head7> (SonarQube has no new-code period for <projectKey>); 0 issues dated after the patient commit <base7>, <n> older issues not counted`.
     - Some left: it fails, detail `no quality gate on main at <head7> (...); <k> issues dated after the patient commit <base7>`,
       and the problems are those issues only (`issueLine`, as today).
   - Gate `NONE` with a new-code period present: fail as today (`quality gate NONE ...`).
   - `sonar.json` also records `baseSha`, `baseCommittedAt` and, for the NONE case, `counted` and `notCounted` issue keys
     or `rule path:line` lines. The `sonar.gate` event adds `olderIssues=<n>` in the NONE case and keeps `newIssues`
     as the counted number.
4. Tests (node:test, the fakes in `test/sonar/fake.ts`):
   - `test/sonar/client.test.ts` or a parse test: `creationDate` and `hasNewCodePeriod` are parsed, both shapes of period.
   - `test/inspect/sonar-check.test.ts`: (a) NONE, no period, two issues dated 2021 and 2026-02 with a base dated
     2026-12-20: passes, detail says 2 older issues not counted; (b) the same plus one issue dated after the base: fails
     with exactly that one problem; (c) an issue with no `creationDate`: counted; (d) NONE with a period: fails as before;
     (e) OK and ERROR unchanged (keep the existing tests passing); (f) base date unreadable: fails with the reason.
   - Update `test/inspect/inspector.test.ts` only as far as the new `SonarRequest` fields need.
5. README.md, the numbered list under "The Inspector also reads SonarQube": add one item after item 3 that says, in
   plain words, what the check does when SonarQube computes no gate (`NONE`, no new-code period), why (`inNewCodePeriod`
   then returns every open issue), and that only issues dated after the patient commit are counted.

## Rules

- Change only `src/sonar/parse.ts`, `src/sonar/client.ts` (only if a type needs it), `src/inspect/sonar-check.ts`,
  `src/inspect/inspector.ts`, the tests named above, and `README.md`.
- No new dependencies. Keep functions under 50 lines; split `runCheck` if it grows.
- `npx tsc --noEmit -p .` passes. Run only `node --test test/inspect/sonar-check.test.ts`,
  `node --test test/inspect/inspector.test.ts`, `node --test test/sonar/client.test.ts` (one at a time).
- Stage only the changed files, by name. Commit once with the message
  `fix: without a SonarQube new-code period, the sonar check counts only issues dated after the patient commit`.
  No trailers.
