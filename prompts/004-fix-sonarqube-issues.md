Read AGENTS.md first.

SonarQube Cloud (project `egbujor-emmanuel_winshift`, branch `main`) failed the quality gate on its first analysis with these open issues:

- MAJOR `typescript:S8786` `src/classify/rules.ts:79`: Simplify this regular expression to reduce its runtime, as it has super-linear performance due to backtracking.
- MAJOR `typescript:S8786` `src/classify/rules.ts:80`: same rule.
- MAJOR `typescript:S8786` `src/classify/rules.ts:109`: same rule.

This matters for WinShift: the classifier reads error messages and stack traces produced by other people's test suites, so a regular expression with catastrophic backtracking is a real denial-of-service risk on hostile or huge input.

Task:
1. Rewrite each flagged regular expression (or replace it with plain string scanning) so it runs in linear time, keeping the exact behaviour the existing tests describe.
2. Add a test per rewritten pattern that feeds a long adversarial input (for example 50,000 characters built to trigger backtracking in the old pattern) and asserts the classifier returns within 200 ms.
3. Check the rest of `src/` for any other regular expression with nested or overlapping quantifiers and fix it the same way.
4. Run `npm test`, `npm run typecheck` and `npm run coverage` until they pass. Commit with `fix: linear-time patterns in the classifier (SonarQube typescript:S8786 x3)`. Do not push.
