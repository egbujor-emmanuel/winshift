Read AGENTS.md first. Read only `src/intake/package-dir.ts`, `src/night/yarn-berry.ts` lines 1–40 and `src/witness/workflow.ts` lines 40–90.

## Review findings

1. **`yarnPath` reaches a shell line.** `berryInstall` in `src/witness/workflow.ts` renders `node ${yarnPath} ${args}` into a `run:` step. `yarnPath` comes from the **patient's** `.yarnrc.yml`. `packageDirProblem` checks it for `..`, absolute paths and a leading `-`, but allows spaces, `;`, `&`, `|`, `$`, backticks, quotes and `${{`. So a repo with `yarnPath: x;curl …|sh` would inject a command into our Actions job.
2. **`packageDir` reaches the workflow too** (`working-directory:`). It comes from our own `patients.json`, so it is trusted, but `${{ … }}` would be evaluated by Actions and `:` or `#` can change the YAML.

## Task

1. Add a strict allowlist to `packageDirProblem`, so it applies to both `packageDir` and `yarnPath`: every segment matches `^[A-Za-z0-9._@+-]+$`, and the whole value matches `^[A-Za-z0-9._@+/-]+$`. Refuse anything else with a clear message. Keep the existing checks.
2. In `src/witness/workflow.ts`, also single-quote every value interpolated into a `run:` line (a small `shellQuote` helper for POSIX `sh`), and render `working-directory:` as a quoted YAML scalar. This is defence in depth on top of the allowlist.
3. `renderWorkflow` validates `packageDir` and `yarnPath` again itself, so it is safe for any caller.

## Tests

- **Refused:** `x;curl a|sh`, `a b`, `$(id)`, `${{ secrets.X }}`, `a:b`, `a#b`, `` `id` `` and `a'b`, for both `packageDir` and `yarnPath`.
- **Accepted:** `packages/kaoto-web`, `.yarn/releases/yarn-4.18.1.cjs` and `@scope/pkg`.
- The rendered workflow for Kaoto-like input quotes both values. A golden test of today's workflow without them is unchanged.

## Check and commit

Run the test globs one at a time, each piped to `Select-Object -Last 15`:

1. `node --test "test/intake/**/*.test.ts"`
2. `node --test "test/night/**/*.test.ts"`
3. `node --test "test/witness/**/*.test.ts"`

Then `npm run typecheck`. Commit with `fix: allowlist and quote patient paths that reach the Witness workflow`. Do not push.

Sessions here are cut off after about 4–5 minutes by a per-minute token limit. Make each tool call count, and commit as soon as the checks pass.

## Status after cut-off 3 (read this first)

The reviewer checked the tree at 13:33: the allowlist in `src/intake/package-dir.ts` (which `yarn-berry.ts` already applies to `yarnPath`), `shellQuote` for `yarnPath` and `--package-dir`, and the quoted `working-directory` are in place; `npm run typecheck` is clean; `test/intake/package-dir.test.ts` and `test/witness/workflow.test.ts` pass 14/14 each. Do not rewrite any of it and do not re-read whole files.

Only one item is left: `renderWorkflow` re-validates. At the top of `renderWorkflow` in `src/witness/workflow.ts`, run `packageDirProblem` on `input.packageDir` and on the yarn path when they are set, and throw `Error("refusing to render the workflow: packageDir <problem>")` (or `yarnPath ...`). Add one test in `test/witness/workflow.test.ts` that a `packageDir` of `a b` and a `yarnPath` of `.yarn/$(id).cjs` both throw. Run only `npm run typecheck` and `node --test test/witness/workflow.test.ts`, each piped to `Select-Object -Last 15`, then commit with the message above.
