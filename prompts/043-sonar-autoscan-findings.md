# 043: fix what SonarQube Cloud's automatic analysis found

This repository is bound to a second SonarQube Cloud project, `egbujor-emmanuel_longshore` (display name "winshift"). It
runs SonarQube Cloud's Automatic Analysis on every push, over the whole repository, and its quality gate fails on main:
reliability C, security C, duplication 23.5%. This is the "SonarCloud Code Analysis" check that is red on every commit.
Fix every open finding at its cause. Do not suppress, mark as false positive, or add `// NOSONAR`.

## 1. `scripts/pull-the-plug.ts`: no command-line value reaches the file system or git (tssecurity S8707, S8705)

All 12 security findings (S8707 path traversal at lines 85-112, S8707 and S8705 at `src/witness/git.ts:52`, S8707 at
`test/witness/repo.ts:17-18`) come from a single source: `--root <dir>` (line 64). Its value flows into `mkdir`, `writeFile`,
`git init`, `git clone` and the test helper `commitFile`.

- Remove the `--root` option. The script always makes a fresh world with
  `mkdtemp(join(tmpdir(), 'winshift-plug-'))` (from `node:fs/promises`), so no part of any path comes from `argv`.
  Remove the "is not empty" check, which is no longer needed, and drop the now unused imports.
- The parser stays strict, so `--root x` is now an error (exit 2, `error: ...`), like any unknown option.
- Update the comment on line 1 and the README paragraph about `npm run demo:plug` if it mentions `--root` (it does not
  today; check).
- Keep the line `The world stays in <folder> ...`, printed through `print` (the profile redaction) as now.

## 2. `scripts/pull-the-plug.ts:115`: a promise that is never awaited (typescript S9383)

In `setup`, `stop` calls `fake.server.close()` without awaiting it. Look at what `close` returns in
`test/witness/server.ts`; if it returns a promise, `await` it; if it takes a callback, wrap it so `stop` waits for the
server to close.

## 3. Two regular expressions with super-linear runtime (typescript S8786)

- `src/inspect/timeouts.ts:43`, `LAST_ARGUMENT = /,\s*(\d[\d_]*)\s*\)\s*;?\s*$/`: the `\s*` before and after the
  optional `;` can match the same spaces. Trim the end of the line before matching and drop the trailing `\s*`, or
  otherwise rewrite it so no two adjacent quantifiers can match the same characters. Behaviour must not change.
- `src/night/info-exclude.ts:18`, `.replace(/ +$/, ...)`: on a line with many spaces not at the end, the engine retries
  ` +` from every space. Count the trailing spaces without a regex instead (for example
  `path.length - path.trimEnd().length`, but only spaces, not tabs; check what `trimEnd` removes and keep exactly
  today's behaviour, which escapes only trailing ASCII spaces).

The existing tests in `test/inspect/timeouts.test.ts` and `test/night/info-exclude.test.ts` (or wherever these are
tested; search) must still pass. Add one test for each that feeds a long adversarial input (for example 50,000 spaces
followed by `x`) and checks it returns the same answer as before, quickly.

## 4. `.github/workflows/ci.yml:25,41`: `npm ci` runs lifecycle scripts (githubactions S6505)

No package in `package-lock.json` has `hasInstallScript`, so change both `npm ci` steps to `npm ci --ignore-scripts`.
Do not change anything else in the workflow.

## 5. `.sonarcloud.properties`: tell the automatic analysis what is source, test and build output

The duplication (23.5%) is entirely `src/view/dist/index.html` and `runs/night-2026-12-22/view.html`: the board's
generated single-file bundle and the night's copy of it. The CI project (`sonar-project.properties`) already excludes
both. Add `.sonarcloud.properties` at the repository root (Automatic Analysis reads this file; it ignores
`sonar-project.properties`) with:

    sonar.sources=src,bin,scripts,web/src
    sonar.tests=test
    sonar.exclusions=src/view/dist/**,runs/**,prompts/**,coverage/**,.reference/**

Nothing else: no rule changes, no new-code changes, and no test-file exclusions beyond what `sonar.tests` means.

## Rules

- Change only `scripts/pull-the-plug.ts`, `test/scripts/pull-the-plug.test.ts`, `src/inspect/timeouts.ts`,
  `src/night/info-exclude.ts`, their two test files, `.github/workflows/ci.yml`, `.sonarcloud.properties`, and
  `test/witness/server.ts` only if `close` must change. Do NOT touch `web/`, `src/view/`, `runs/`, or the README beyond
  the one paragraph.
- `test/scripts/pull-the-plug.test.ts`: drop `--root` from the two runs. To clean up, list the `winshift-plug-*` entries
  of `os.tmpdir()` before each run and remove the new ones after it. Add one case to the "rejects" test: `--root x`
  exits 2.
- `npx tsc --noEmit -p .` passes. Run only the test files you changed, one at a time
  (`node --test test/scripts/pull-the-plug.test.ts`, and so on). Do NOT run the whole suite.
- Stage only the files you changed, by name (`git add -- <file> ...`), never `git add -A` or `git add .`: other work
  is in progress in this tree.
- Commit once, with the message `fix: what SonarQube Cloud's automatic analysis found`. No Co-Authored-By or any other
  trailer.
