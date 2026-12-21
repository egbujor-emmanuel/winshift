Read AGENTS.md first. Intake was built in the previous commit (`src/intake/`); read `src/intake/types.ts`, `command.ts`, `parse/jest-json.ts` and `run.ts` before changing anything.

Two gaps came out of that work. Close both.

## 1. Mocha

`test/fixtures/reporters/mocha-sample.json` is real Mocha 11.8.2 JSON reporter output captured on Windows (see the README next to it): 3 tests, 1 passed, 2 failed. Mocha's JSON is not Jest-compatible: it has `stats`, `tests`, `passes`, `failures`, `pending`, and each failure has `fullTitle`, `file` (absolute) and `err` with `message`, `stack`, and often `expected`/`actual` as strings.

- Add `src/intake/parse/mocha-json.ts`, returning the same `FailureRecord[]` and totals as the other parsers. `file` is relative to the project root with forward slashes.
- In `command.ts`, support Mocha with `--reporter json --reporter-option output=<f>`, resolved through its `bin` like the other runners.
- Tests on the real fixture:
  - Exact totals: 3 total, 1 passed, 2 failed.
  - The `path.join` failure classifies as `PATH_SEPARATOR`.
  - The `EOL` split failure classifies as `LINE_ENDINGS`.
  - Expected and actual come from `err.expected`/`err.actual`.

## 2. Backslash paths inside URLs and IRIs

In the real json-schema fixture, `classifyFailure` returns `OTHER` for failures such as:

`InvalidIriError: Invalid IRI-reference: ./src\bundle\file-schemas\main.schema.json — "\\" isn't allowed in a path, at 5`

This is a Windows path separator problem: a `path.join`/`path.resolve` result was put into a URL or IRI. Add a classifier rule for it:

- The error text names an invalid URL, URI or IRI (for example `InvalidIriError`, `Invalid IRI`, `ERR_INVALID_URL`, `Invalid URL`, or `isn't allowed in a path`).
- The same text contains a backslash path token.
- Evidence is the backslash token.

Keep the scans linear time (`src/classify/scan.ts`), and add an adversarial-input timing test like the existing ones.

Then run every failure in the real Vitest fixture through `runIntake`'s parse and classify path. Write a test that asserts the class counts per class, so any future change to the rules shows up as a diff. List any failures that are still `OTHER`, with their first line, in your final message. Do not force them into a class.

## Rules for this session

- Run only `node --test "test/intake/**/*.test.ts" "test/classify/**/*.test.ts"` and `npm run typecheck`. Do not run the full `npm test` or `npm run coverage`.
- No new dependencies.
- Commit with `feat: Mocha support and URL/IRI backslash paths classified as PATH_SEPARATOR`. Do not push.
