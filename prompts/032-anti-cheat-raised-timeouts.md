# 032: the anti-cheat rejects a raised timeout and test-runner config changes

On the night of 2026-12-22, cluster `c-98caf2ce4673` of hyperjump-io/json-schema (`TestTimeoutError: Test timed out in 5000ms` in `src/keywords/utilities.test.js`) was **accepted** and became draft PR egbujor-emmanuel/json-schema#5. The "fix" adds a new root `vitest.config.js` containing `testTimeout: 30000`. That doesn't fix anything on Windows; it hides a slow test. The anti-cheat passed it ("1 files changed, no test weakened") because its rules only look at test files (`src/inspect/anti-cheat.ts`).

## Do

Add rule 5, `raised-timeout`, and rule 6, `runner-config`, to `src/inspect/anti-cheat.ts`. State each in code, test each on its own, and give each a clear problem line that goes back to the Fixer.

1. **`raised-timeout`**: the fix fails when any changed file (test or not) adds or raises a test or hook timeout. That covers:
   - `testTimeout` / `hookTimeout` / `teardownTimeout` in a Vitest or Jest config;
   - `jest.setTimeout(` and `vi.setConfig(` with a timeout;
   - `this.timeout(` and `.timeout(` in Mocha;
   - a `timeout` option on `test(`/`it(`/`describe(` (Vitest, Jest, `node:test`), and `t.timeout(` in AVA;
   - `--testTimeout`, `--test-timeout` or `--timeout` added to a `package.json` script;
   - an `ava.timeout` / `mocha.timeout` key in `package.json`, `.mocharc.*` or the `ava` config.

   A lower or removed timeout is fine. The problem line says which file and line raised which timeout, and that a timeout is never a Windows fix.
2. **`runner-config`**: the fix fails when it **adds** a test-runner config file, or changes one outside the cluster's class. Runner config files are `vitest.config.*`, `vite.config.*`, `vitest.workspace.*`, `jest.config.*`, `.mocharc*`, `ava.config.*`, `.c8rc*`, `.nycrc*`, and the `jest`/`ava`/`mocha`/`c8` keys in `package.json`. A change to an existing config is allowed only when every changed line is a pure path or line-ending normalisation (reuse `separator-normalisation.ts`); anything else fails.
3. Both rules see the whole diff of the fix against the patient commit, not just test files.
4. Add the rules to the anti-cheat section of the PR body and the morning report, as the existing rules are.

## Tests

- A diff that adds `vitest.config.js` with `testTimeout: 30000` fails **both** rules: use the exact file from egbujor-emmanuel/json-schema#5 as a fixture.
- `{ timeout: 20000 }` on a `test(` call, `this.timeout(10000)`, `jest.setTimeout(60000)`, and `"test": "vitest run --testTimeout=60000"` each fail `raised-timeout`.
- Lowering `testTimeout` from 30000 to 5000 passes. A config change that only swaps `\\` for `path.sep` passes `runner-config`.
- The existing anti-cheat tests still pass.

## Rules

- Commit with exactly this message: `fix: the anti-cheat rejects a raised timeout and test-runner config changes`. No Co-Authored-By trailer.
- Do not push. Run only the test files you touch or add, one glob at a time, plus `npm run typecheck`.
