Read AGENTS.md first, then `src/intake/command.ts`, `src/intake/parse/jest-json.ts`, `src/intake/run.ts` and `test/intake/vitest-classes.test.ts`.

## Why

On the real json-schema fixture, only 4 of 31 Windows failures get a class; 27 are `OTHER`. The classifier isn't wrong: Vitest's built-in JSON reporter writes only `failureMessages`, and Vitest shortens those to `expected [ Array(1) ] to deeply equal [ Array(1) ]`. It has no `expected`, `actual` or diff.

Vitest keeps them on each error in memory. A probe reporter run on json-schema's `src/lint/lower.test.js` and `src/lint/find-schema.test.js` (Vitest 5.1.2, Windows) got:

- expected `"schema": "file:///schemas/a.schema.json#/not"`, actual `"schema": "file:///C:/schemas/a.schema.json#/not"`.
- expected message `'..\..\..\..\..\..\nothing-here\a.schema.json' doesn't exist`, actual `TypeError ... isn't a file URL: File URL path must be absolute` with code `ERR_INVALID_FILE_URL_PATH`.

So WinShift needs its own evidence reporter.

## What to build

1. `src/intake/reporters/vitest-evidence.mjs`
   - Plain JavaScript, no imports outside `node:`, because it is loaded by the patient's own Vitest, from outside our package.
   - A default-export reporter class that supports both reporter APIs:
     - Vitest 4 and later: `onTestCaseResult(testCase)` plus `onTestRunEnd(testModules, unhandledErrors, reason)`.
     - Vitest 1 to 3: `onFinished(files, errors)`, walking `task.tasks` for `type === 'test'` with `result.state === 'fail'`.
     - Never both for the same run.
   - It writes one JSON file to the path in the `WINSHIFT_VITEST_OUT` environment variable, with:
     - totals: total, passed, failed, skipped/pending, counted from the test cases, not from the JSON reporter;
     - every failed test with `file` (the module id), `fullName`, and each error's `name`, `message`, `stack`, `expected`, `actual`, `diff`, `code`;
     - unhandled errors.
   - Bound every string, for example 20,000 characters, and the total size. Strip ANSI.
   - Never throw out of a hook: catch, record the problem in the output, and carry on.
2. `src/intake/command.ts`
   - For Vitest, run with `--reporter=<file URL of vitest-evidence.mjs>` (use `pathToFileURL`) plus `--reporter=json --outputFile=<f>`, and set `WINSHIFT_VITEST_OUT` in the child environment.
   - If the evidence file is missing or unreadable, fall back to the JSON report and record that the fallback happened.
3. `src/intake/parse/vitest-evidence.ts`
   - Parse the evidence file into the same `FailureRecord[]` and totals.
   - Fill `expected`/`actual` from the reporter, and put `code` into the text the classifier reads.
4. Classifier (`src/classify/rules.ts`), linear-time scans only (`src/classify/scan.ts`):
   - `DRIVE_LETTER`: a `file:///` URL that has a drive letter on one side and not on the other, anywhere in expected/actual, not only when the whole values are URLs.
   - `ERR_INVALID_FILE_URL_PATH` or `File URL path must be absolute` mean a drive-less or relative path was turned into a file URL: `DRIVE_LETTER`.
   - Evidence is the exact differing substring.
5. Tests:
   - Unit tests for the reporter: call its hooks with objects shaped like Vitest's (both APIs), and assert the output file. No Vitest dependency.
   - Parser and classifier tests on `test/fixtures/reporters/vitest-evidence-json-schema.json`. It doesn't exist yet: I will capture it from the real json-schema suite with your reporter after you commit. For now, write the test to skip with a clear reason when the file is missing, and say so in your final message.

## Rules for this session

- Run only `node --test "test/intake/**/*.test.ts" "test/classify/**/*.test.ts"` and `npm run typecheck`. Do not run the full `npm test`, `npm run coverage`, or json-schema's suite.
- No new dependencies.
- Commit with `feat: Vitest evidence reporter keeps expected, actual and diff for the classifier`. Do not push.
