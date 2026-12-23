Read AGENTS.md first. Read files by line range only.

## What a dry run on the next patient showed

sindresorhus/trash-cli (issue #44, open: "Tests fail on Windows due to backslash paths in `globby` and direct `./cli.js` execution"). `winshift witness-run` on Windows gives AVA, 5 tests, 5 failures, all `OTHER` (`AssertionError: t.false() Value is not false`). It exposed two bugs that would stop the night on this patient.

### Bug 1: no lockfile, no install

trash-cli has no `package-lock.json`, `yarn.lock` or `pnpm-lock.yaml`. `installDependencies` returns `installed: false`, so the night would run Intake with no `node_modules` and fail. The Witness workflow runs `npm ci`, which also fails without a lockfile.

Fix:

- When there is no lockfile and `package.json` has dependencies or devDependencies, install with `npm install --no-package-lock --ignore-scripts --no-audit --no-fund` (scripts as with `npm ci`: opt-in only). `--no-package-lock` keeps the Fixer's worktree free of a generated lockfile that `commitWorktree` would otherwise commit.
- Record what was resolved: after the install, write `npm ls --json --depth=0` (through the same absolute npm path, stripped env) to the run folder as `install/resolved.json`, and log an `install.unlocked` event with the patient and the reason.
- The Witness workflow uses the same command when the patient has no lockfile, so both sides resolve from the registry within the same hour.
- The worktree install (`src/night/worktree-deps.ts`) uses the same rule.

### Bug 2: failures without a test file

AVA's records come back with `file: ''`. `clusterFailures` filters `''` out of `files`, so the cluster's `files` is `[]`. The Inspector's `cluster-tests` check then passes `files: []`, which `validateFiles` rejects. That fix could never be accepted.

Fix, in this order:

1. **Fill the file at parse time** where the runner's output has it. Check the AVA parser in `src/intake/parse/` (AVA prints `file › title` when there is more than one file; the TAP or JSON reporter may carry it). If the output does not have it and the project has exactly one test file (from `detected.testPaths`, or AVA's default globs resolving to one file, `test.js` here), use that file.
2. **Otherwise**, let the cluster record `files: []` with a `byTitle: true` flag. The Inspector's `cluster-tests` check then runs the full suite once and judges only the cluster's test titles. Do not pass an empty `files` array anywhere: a missing `files` means "the whole suite".
3. The Fixer prompt lists the titles when there is no file.

## Tests

- **Install:** no lockfile with devDependencies gives the `npm install --no-package-lock --ignore-scripts …` command (injectable runner) and a `resolved.json`. No lockfile and no dependencies does no install. With a lockfile, `npm ci` is unchanged.
- **Workflow:** the YAML for a no-lockfile patient has the `npm install --no-package-lock` line, and is unchanged otherwise.
- **AVA single file:** a fixture AVA output for one `test.js` with 2 failures gives `file: 'test.js'` on both, and the cluster has `files: ['test.js']`.
- **byTitle:** a cluster built from records with no file has `byTitle: true`. The Inspector's `cluster-tests` check calls Intake with no `files` and judges by title: pass when those titles pass, fail when one still fails.
- No call anywhere builds `files: []`. Assert this through the `validateFiles` error path not being hit in the byTitle test.

## Check and commit

Run the test globs one at a time, each piped to `Select-Object -Last 15`:

1. `node --test "test/night/**/*.test.ts"`
2. `node --test "test/intake/**/*.test.ts"`
3. `node --test "test/inspect/**/*.test.ts" "test/diagnose/**/*.test.ts"`
4. `node --test "test/witness/**/*.test.ts"`

Then `npm run typecheck`. Commit with `fix: install patients without a lockfile, and judge file-less failures by title`. Do not push.

Sessions here are cut off after about 4–5 minutes by a per-minute token limit. Make each tool call count, and commit as soon as the checks pass. If both bugs do not fit one session, commit Bug 1 alone first with `wip:`.

## Also: a disk guard (found the same morning)

A dry Kaoto install on this laptop failed with `ENOSPC: no space left on device`; the drive had 5.4 GB free. An unattended night must not crash on a full disk.

- Before each patient's `prepare` step and before each Fixer worktree install, check the free space of the run folder's drive with `fs.statfs`.
- Below `WINSHIFT_MIN_FREE_GB` (default 3), log `disk.low` with the free GB and skip that patient, or that cluster, as `deferred` with the reason "low disk". Never fail the night for it.
- `winshift doctor` gets a "Free disk" row: warn below 10 GB, fail below 3 GB.
- Tests: an injected `statfs` returning 2 GB defers the patient and logs `disk.low`; 20 GB proceeds; the doctor row at 5 GB is a warning.

Add `test/cli/**/*.test.ts` to the check list.

## Status after cut-off (read this first)

Already committed: `07068e4` (unlocked npm install, resolved.json, witness workflow) and `553fafe` (file-less AVA failures). The reviewer verified both: 605 tests, 0 fail, typecheck clean, CI green. Do not redo them.

In the tree, uncommitted: the disk guard (`src/night/disk-guard.ts`, `test/night/disk-guard.test.ts`, edits in `night.ts`, `patient-flow.ts`, `doctor-checks.ts`, `test/cli/doctor.test.ts`). Finish only what is missing from the disk-guard section above, then these two small items:

1. SonarQube S8786 (MAJOR) in `src/intake/yarnrc.ts:16`: `raw.replace(/\s+#.*$/, '')` is super-linear. Replace it with a linear scan: find the first `#` that is preceded by whitespace (outside quotes is not needed; keep today's behaviour), cut there, then `trim()`. Add a 50,000-character near-miss test (`'a' + ' '.repeat(50_000) + 'b'`) that must finish within 100 ms, next to the existing yarnrc tests.
2. `resolved.json` (in `src/night/unlocked-install.ts`) is written raw, and `npm ls --json` contains the absolute repo path. Pass the text through the same redactor the event log uses (`src/util/redact.ts`) before writing, and assert in the existing install test that a `<HOME>`-redacted path appears instead of the raw one.

Run, one at a time, each piped to `Select-Object -Last 15`: `npm run typecheck`, `node --test "test/night/**/*.test.ts"`, `node --test "test/cli/**/*.test.ts"`, `node --test "test/intake/**/*.test.ts"`. Then commit with the message above.
