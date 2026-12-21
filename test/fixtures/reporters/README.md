# Real reporter output

Captured on a Windows 10 laptop (Node 24) on 2026-12-21, from unmodified checkouts of the patient projects. The parsers in `src/intake/parse/` are tested against these files.

| File | Project | Command | Result on Windows |
|---|---|---|---|
| `vitest-json-schema.json` | hyperjump-io/json-schema @ 1df42ee | `vitest run --reporter=json --outputFile=<f>` | 13,616 tests: 13,561 passed, 31 failed, 24 pending (129 files, 11 failed) |
| `ava-trash-cli.tap` | sindresorhus/trash-cli @ aa34e93 | `ava --tap` | 5 tests, 5 failed |
| `mocha-sample.json` | a three-test sample project (no patient uses Mocha yet) | Mocha 11.8.2 `--reporter json --reporter-option output=<f>` | 3 tests: 1 passed, 2 failed (`path.join` against `fixtures/a.json`; `` `one${EOL}two`.split('\n') ``) |

Changes from the raw output:

- Local paths were rewritten to `C:/work/<project>/...` and `C:/Users/user/...`, in every slash and URL-encoding form.
- In the Vitest file, passed assertion results and fully passing test files were dropped to keep the file small (5 MB raw, 31 KB here). The top-level totals are the real ones.

An earlier run of the same json-schema suite gave 30 failures and 13,562 passes, so one of these failures is flaky on Windows. The Witness and Inspector steps have to tell flaky failures apart from deterministic ones.
