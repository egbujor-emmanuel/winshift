Read AGENTS.md first, then the Intake row of the crew table in PRD.md.

Build the Intake agent's core: detect how a JavaScript or TypeScript project runs its tests, run them on Windows with a machine-readable reporter, and turn the reporter output into failure records that `classifyFailure` in `src/classify/rules.ts` can read.

## Real reporter output to build against

`test/fixtures/reporters/` holds output captured on this Windows laptop from real projects (see its README). Local paths were replaced with `C:/work/...` and `C:/Users/user/...`:

- `vitest-json-schema.json`: Vitest `--reporter=json` from json-schema. It has 31 Windows failures across 11 files, mostly backslash paths in IRIs and expectations. Passed assertions were trimmed to keep the file small, so take the totals from the top-level `numTotalTests`/`numPassedTests`/`numFailedTests`/`numPendingTests` when present (13,616 / 13,561 / 31 / 24) and count the assertions only as a fallback.
- `ava-trash-cli.tap`: AVA `--tap` from trash-cli (5 of 5 tests fail on Windows).

Read both in full before writing a parser. Parse what is actually there; do not invent fields. If a field you need is missing in the real output, say so in a comment and fall back.

## What to build

1. `src/intake/detect.ts`
   - Package manager from the lockfile: `package-lock.json` npm, `pnpm-lock.yaml` pnpm, `yarn.lock` yarn, `bun.lock`/`bun.lockb` bun, none means npm without a lockfile.
   - Test runner from `scripts.test` and the dependencies: `vitest`, `jest`, `mocha`, `ava`, `node --test`. Handle `scripts.test` chains such as `xo && ava`: find the runner command, skip linters.
   - Return a typed result, or a typed "unsupported" reason, never a guess.
2. `src/intake/command.ts`
   - Build the command for each runner with its machine-readable reporter writing to a file under the run directory: Vitest `--reporter=json --outputFile=<f>`, Jest `--json --outputFile=<f>`, AVA `--tap`, `node --test --test-reporter=tap`.
   - Do not go through a shell and do not call `npx`/`.cmd` shims. Resolve the runner's `bin` entry from `node_modules/<runner>/package.json` and run `process.execPath <bin.js> <args>` with `execFile` and an argument array. This avoids the Windows `.cmd` quoting problems WinShift exists to fix.
   - A timeout and a maximum output size are required options.
3. `src/intake/parse/`: one parser per format, all returning the same `FailureRecord[]`:
   - `{ file, title, message, stack?, expected?, actual? }`, where `file` is relative to the project root, with forward slashes, so the same test has the same id on Windows and Linux.
   - Vitest JSON and Jest JSON (Vitest's JSON reporter writes the Jest-compatible shape; one parser, with tests on the real Vitest file).
   - TAP version 13 with YAML diagnostic blocks, for AVA and `node --test`. Pull `expected`/`actual` from the diagnostics or from the assertion diff text where the real output has them.
   - Strip ANSI colour codes. Every scan must be linear time (see `src/classify/scan.ts` and the S8786 fix in git history); bound the input size.
4. `src/intake/run.ts`: `runIntake(projectDir, runDir, options)`. Detect, run, parse, and classify each failure with `classifyFailure`. Return totals (`total`, `passed`, `failed`) plus classified failures. Write the raw reporter output to `runDir` so every result can be traced to evidence. A runner that crashes or times out is a typed result, not a thrown error.
5. Tests in `test/intake/`:
   - Parser tests on the two real fixtures, with exact counts:
     - json-schema: 31 failed, 13,561 passed, 24 pending, 13,616 total.
     - trash-cli: 5 failed, 0 passed.
   - Spot checks that a known backslash-path failure classifies as `PATH_SEPARATOR`.
   - Detection tests on small `package.json` objects.
   - One end-to-end test that runs `runIntake` on a tiny `node --test` project created in a temp directory. No install and no network: one passing test and one failing test whose expected value has a forward slash while the actual value comes from `path.join`. On Windows it must come back as one failure classified `PATH_SEPARATOR`; on Linux it passes, and the test must assert accordingly.

## Rules for this session

- Run only `node --test "test/intake/**/*.test.ts" "test/classify/**/*.test.ts"` and `npm run typecheck`. Do **not** run the full `npm test` or `npm run coverage`: the full suite runs outside this session.
- No new dependencies.
- Commit with `feat: intake detects the runner, runs it without shims and parses Vitest, Jest and TAP output`. Do not push.
