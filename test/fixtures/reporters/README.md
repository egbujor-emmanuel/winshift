# Real reporter output

Captured on a Windows 10 laptop (Node 24) on 2026-12-21, from unmodified checkouts of the patient projects. The parsers in `src/intake/parse/` and the classifier are tested against these files.

| File | Project | How it was produced | Result on Windows |
|---|---|---|---|
| `vitest-json-schema.json` | hyperjump-io/json-schema @ 1df42ee (Vitest 5.1.2) | `vitest run --reporter=json --outputFile=<f>` | 13,616 tests: 13,561 passed, 31 failed, 24 pending (129 files, 11 failed) |
| `vitest-evidence-json-schema.json` | hyperjump-io/json-schema @ 1df42ee (Vitest 5.1.2) | WinShift's own `runIntake` (detect, run Vitest without shims, `src/intake/reporters/vitest-evidence.mjs`) | 13,616 tests: 13,562 passed, 30 failed, 24 skipped, with `expected`, `actual`, `diff` and `code` for every failure |
| `ava-trash-cli.tap` | sindresorhus/trash-cli @ aa34e93 | `ava --tap` | 5 tests, 5 failed |
| `mocha-sample.json` | a three-test sample project (no patient uses Mocha yet) | Mocha 11.8.2 `--reporter json --reporter-option output=<f>` | 3 tests: 1 passed, 2 failed (`path.join` against `fixtures/a.json`; `` `one${EOL}two`.split('\n') ``) |

## Changes from the raw output

- **Patient checkouts:** paths were rewritten to `C:/work/<project>/...`, in every slash and URL-encoding form.
- **The user profile:** paths keep their Windows shape. The long name became `User Name` (space kept, `User%20Name` when URL-encoded) and the 8.3 short name became `USERNA~1` (`USERNA%7E1`). Several json-schema failures are exactly this difference: `os.tmpdir()` gives the short name and the resolved path gives the long one.
- **The Vitest JSON file:** passed assertion results and fully passing test files were dropped to keep the file small (5 MB raw, 31 KB here). The top-level totals are the real ones.
- **The evidence file:** it is complete; only the names above were changed.

## The flaky test

The two json-schema runs differ by one test. `codePointLengthIsWithin agrees with codePointLength` (`src/keywords/utilities.test.js`) hit Vitest's 5,000 ms timeout in the first run and passed in the second. That is load, not Windows. The Witness and Inspector steps have to tell flaky failures apart from deterministic ones before anything is called Windows-only.
