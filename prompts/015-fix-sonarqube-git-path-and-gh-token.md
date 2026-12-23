Read AGENTS.md first.

SonarQube Cloud (project `egbujor-emmanuel_winshift`, branch `main`) has failed the quality gate since `034adac`: the new-code security rating is B, from one open issue:

- MINOR `typescript:S4036` `src/witness/git.ts:36`: Make sure the "PATH" variable only contains fixed, unwriteable directories.

The line is `execFile('git', [...args], ...)`. A bare `git` is looked up on PATH, so a `git.exe` planted in a writable PATH directory (or in the patient's own folder on Windows) would run instead of the real one. `src/intake/exec.ts` already solved the same rule for `taskkill` with an absolute System32 path; follow that style.

Task:
1. **Resolve git to an absolute path once, then cache it.**
   - Order: `WINSHIFT_GIT` if it is set (it must be absolute and an existing file, or fail with a clear message); then fixed locations. On Windows these are `%ProgramFiles%\Git\cmd\git.exe` and `%ProgramFiles(x86)%\Git\cmd\git.exe`, falling back to `C:\Program Files\Git\cmd\git.exe` when the variable is unset. Elsewhere they are `/usr/bin/git` and `/usr/local/bin/git`.
   - Never search PATH. If nothing is found, `git()` rejects with a `GitError` that says to set `WINSHIFT_GIT`.
   - Put this in a small exported function (for example `resolveGitBinary(env, platform, exists)`) so the tests can feed fake environments without touching the disk.
2. **Use that path in `git()`.** Check every other `execFile`/`spawn` in `src/` (`src/intake/exec.ts`, `src/night/install.ts`, and anything new) and confirm in your final message that each one gets an absolute or previously resolved path, not a bare name looked up on PATH. Fix any that don't, the same way.
3. **Withhold `GH_TOKEN` too.** The GitHub CLI reads `GH_TOKEN` as well as `GITHUB_TOKEN`, so the code under repair must not see it either. Add `GH_TOKEN` (and `GITHUB_PAT`) wherever `GITHUB_TOKEN` is withheld today:
   - `WITHHELD` in `src/fix/tirion.ts`;
   - `SECRET_VARIABLES` in `src/intake/exec.ts`;
   - `gitEnvironment` in `src/witness/git.ts`.

   Extend the existing tests that assert `GITHUB_TOKEN` is removed so they cover the new names.
3b. **Dependency install in `src/night/install.ts` (review findings).**
   - `run()` calls `execFile` with no `env`, so the patient's `npm ci` inherits `GITHUB_TOKEN` and every other secret, and the patient's own install scripts run with it. Pass the same stripped environment the test runner gets (reuse `runnerEnvironment()` from `src/intake/exec.ts`, which now also drops `GH_TOKEN`/`GITHUB_PAT`).
   - Add `--ignore-scripts` to every install command. If a patient really needs its build scripts, that becomes an explicit per-patient opt-in in `patients.json` (`installScripts: true`), off by default.
   - `pnpm.cmd`/`yarn.cmd`/`bun.cmd` found on PATH and run by `execFile` throw `EINVAL` on Node ≥ 20 (CVE-2024-27980), and a PATH search is the same S4036 risk. Prefer each manager's JS entry point run under `process.execPath`, as npm already is. For pnpm and yarn, look next to Node or in Corepack's folder. If none is found, fail with a clear message naming the manager instead of searching PATH.
   - Test: the install env has no `GITHUB_TOKEN`/`GH_TOKEN`; the args contain `--ignore-scripts` unless the patient opted in.
4. **Tests** for the resolver:
   - `WINSHIFT_GIT` relative is refused;
   - `WINSHIFT_GIT` missing is refused;
   - the Windows fixed path is chosen when it exists;
   - the Linux path is chosen when it exists;
   - nothing found gives the clear error;
   - PATH is never consulted (a fake env whose PATH points at a folder holding a `git.exe` still does not pick it).
5. **Check.** Run only `node --test "test/witness/**/*.test.ts" "test/fix/**/*.test.ts" "test/intake/**/*.test.ts" "test/night/**/*.test.ts"` and `npm run typecheck`. Do not run the full suite.
6. **Commit** only the files this task touched, with `fix: absolute git and package-manager paths, secrets withheld from installs and code under repair (SonarQube S4036)`. Do not push. Leave other untracked files alone.

Keep this session lean. Read long files by range.

## Status after two cut-off sessions (05:45)

The code for steps 1–4 is written and in the tree. New: `src/witness/git-binary.ts`, `src/witness/git-error.ts`, `src/night/manager-binary.ts`, plus tests. Both sessions were cut off while the test globs ran.

Do not re-read or re-check the code. Run the test globs **one at a time**, each piped to `Select-Object -Last 15`:

1. `node --test "test/witness/**/*.test.ts"`
2. `node --test "test/fix/**/*.test.ts" "test/intake/**/*.test.ts"`
3. `node --test "test/night/**/*.test.ts"`

Then `npm run typecheck`. Fix only what fails, then commit at once.
