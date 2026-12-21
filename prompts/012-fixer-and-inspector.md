Read AGENTS.md first, then the Fixer and Inspector rows of the crew table in PRD.md. Also read:

- `src/intake/run.ts` and `src/intake/exec.ts`;
- `src/witness/witness.ts` and `src/witness/compare.ts`;
- `src/durable/journal.ts`;
- `src/log/events.ts`.

Build the Fixer and the Inspector, plus the flaky-failure rerun the Witness needs. The 6-hour unattended run starts tonight on top of this, so every failure path must end in a recorded result, never a crash.

## 1. Flaky rerun (`src/witness/flaky.ts`)

Before a Windows failure counts as real, rerun only the failing test files on Windows twice more, with the same runner and reporter as Intake. Pass the file list on the runner's command line; for Vitest and Jest, files are positional arguments.

- A test that fails in all 3 runs is `deterministic`.
- Anything else is `flaky`.

Flaky failures are reported but never sent to the Fixer.

Test with a tiny `node --test` project in a temp directory, with one test that always fails and one that fails only on the first run (state in a file).

## 2. Clusters (`src/diagnose/cluster.ts`)

Group the deterministic, Windows-only failures by root cause. Two failures share a cluster when they have the same class and the same evidence after normalising separators and case. A cluster id is a stable hash of class plus normalised evidence, so the same night re-run yields the same ids.

Within one test file, an `OTHER` failure joins the cluster of a classified failure from the same file, as `knock-on`, and is listed but not counted as fixed unless it passes later.

Tests on the real `test/fixtures/reporters/vitest-evidence-json-schema.json`.

## 3. Fixer (`src/fix/fixer.ts`)

For one cluster, run Tirion headless in a git worktree on branch `winshift/<cluster-id>`, created from the patient commit.

- **Binary:** `WINSHIFT_TIRION`, else `%LOCALAPPDATA%\Programs\tirion\tirion.exe` on Windows, absolute path only.
- **Arguments:** `--prompt <text> --format result-json --access workspace --prompt-permission-mode auto-approve-ask --timeout <s>`, with `cwd` set to the worktree.
- **The prompt:** generated from data and states:
  - the class;
  - each failing test with its file, title, expected/actual/diff, excerpts bounded;
  - the rule that the fix goes in source code, not in the tests;
  - never skip, delete, `.only` or platform-guard a test;
  - never weaken an assertion.
- **Result:** parse Tirion's result JSON: `session_id`, `outcome.status`, `exit_classification`, `final_text`, and `usage.turn.estimated_usd_micros`. Tirion's stderr reports `quota exhausted; resets in 1h 6m (2026-12-21 20:10)` when the plan is used up. Parse that into a typed `quota-exhausted` result with the reset time (local time, as printed), and keep a sample of that exact line in a test.
- **Retries:** a `provider stream failed` or a non-zero exit with a session id is retried once with `--resume <session>`. Record the session id durably first, through the journal, with key `winshift:<repo>:<cluster-id>:fix`.

## 4. Inspector (`src/inspect/inspector.ts`)

A fix is accepted only when all of these pass, each recorded with evidence paths:

- **Cluster tests:** the cluster's tests pass on Windows (rerun only those files).
- **Full suite:** it shows no new failures compared with the Intake baseline (match by file and title).
- **Anti-cheat:** in the diff against the patient commit:
  - test count not lower;
  - no new `.skip`, `.only`, `.todo`, `skip:`, `it.skipIf`, `test.skipIf`, or `process.platform` checks in test files;
  - no deleted test files;
  - no changed assertion lines in test files unless the class is one whose fix belongs in the test's expectation (`PATH_SEPARATOR` or `LINE_ENDINGS` expectations built with a hard-coded `/` or `\n`), and then only where the new line uses `path.join`/`path.sep`/`os.EOL` or normalises.

  State each rule in code with a test.
- **Linux witness:** `runWitness` on the fix branch.

If a check fails, the evidence goes back to the Fixer by resuming its session, at most 2 rounds, then the cluster is `needs-human`. The SonarQube check comes later and is not part of this prompt; leave a typed `sonar: 'not-run'` field.

## Rules for this session

- **Tests:** no network, no real Tirion, no real GitHub in tests. Fake Tirion is a small Node script that writes a result JSON and stderr, pointed to by `WINSHIFT_TIRION`.
- **Commands:** run only `node --test "test/witness/**/*.test.ts" "test/diagnose/**/*.test.ts" "test/fix/**/*.test.ts" "test/inspect/**/*.test.ts"` and `npm run typecheck`.
- No new dependencies. Modules under 300 lines.
- Commit with `feat: flaky rerun, root-cause clusters, Tirion Fixer and anti-cheat Inspector`. Do not push.
