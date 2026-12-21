Read AGENTS.md first.

SonarQube Cloud (project `egbujor-emmanuel_winshift`, branch `main`) failed the quality gate on `1934ee2`: new-code reliability rating C, from one open issue:

- MAJOR bug `javascript:S3403` `src/intake/reporters/vitest-evidence.mjs:92`: Remove this "===" check; it will always be false. Did you mean to use "=="?

The line is `if (out.message === undefined) out.message = '';` in `serializeError`, where `out` starts as `{}` and the loop over `ERROR_FIELDS` may set `message`.

Task:
1. Check whether the check really can be true at runtime, and say so in your final message. Either way, rewrite it so the intent is explicit and the analyzer can follow it. For example, build `out` with `message` always present, or use `out.message ??= ''`.
2. Read the rest of `vitest-evidence.mjs` for any other comparison against a value that cannot occur, and fix it the same way.
3. Keep the reporter's tests passing, and add one that feeds an error object with no `message` and asserts `message` is `''` in the output.
4. Run only `node --test "test/intake/**/*.test.ts" "test/classify/**/*.test.ts"` and `npm run typecheck`. Do not run the full suite.
5. Commit with `fix: explicit default message in the Vitest evidence reporter (SonarQube S3403)`. Do not push.
