Read AGENTS.md first.

SonarQube Cloud (project `egbujor-emmanuel_winshift`, branch `main`) fails the quality gate on `df202da` with a new-code reliability rating below A. The open issues:

- CRITICAL `typescript:S2871` `src/cli/report.ts:28`: Provide a compare function that depends on "String.localeCompare", to reliably sort elements alphabetically.
- CRITICAL `typescript:S2871` `src/night/manifest.ts:76`: same.
- CRITICAL `typescript:S2871` `src/diagnose/cluster.ts:57`: same.
- MAJOR `typescript:S8786` `src/night/quota.ts:8`: Simplify this regular expression to reduce its runtime, as it has super-linear performance due to backtracking.
- MAJOR `typescript:S8786` `src/inspect/anti-cheat.ts:35`: same.

Task:

1. **S2871.** Give each `sort()` an explicit compare function.
   - Where the order must be stable across machines (ids, file paths, dates, anything that feeds a hash, a journal key or a report), use a plain code-unit comparison: `(a, b) => (a < b ? -1 : a > b ? 1 : 0)`. Do not use `localeCompare`, because locale order differs between Windows and Linux and these orders must not.
   - Put that comparison in one small exported helper (for example `compareCodeUnits` in `src/util/compare.ts`) and use it everywhere `sort()` is called on strings in `src/`.
   - Grep for every other bare `.sort()` in `src/`, not only the three listed.
2. **S8786.** Rewrite the two regexes so that no part can match the same text in more than one way: no nested quantifiers, no adjacent overlapping `\s*`/`.*`. Use anchored, linear patterns, or parse the text by hand with `indexOf`/`split`.
   - Keep the behaviour exactly. The existing tests must pass unchanged.
   - Add one test per regex that feeds a 50,000-character near-miss input and asserts it returns within 100 ms.
3. **Check.** Run only `node --test "test/cli/**/*.test.ts" "test/night/quota.test.ts" "test/night/manifest*.test.ts" "test/diagnose/**/*.test.ts" "test/inspect/**/*.test.ts"` and `npm run typecheck`, each piped to `Select-Object -Last 15`.
4. **Commit** only these files with `fix: explicit sort order and linear regexes (SonarQube S2871, S8786)`. Do not push.

Sessions here are cut off after about 4–5 minutes by a per-minute token limit. Read files by line range, make each tool call count, and commit as soon as the checks pass.
