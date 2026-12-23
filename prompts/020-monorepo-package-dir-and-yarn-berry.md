Read AGENTS.md first. Read files by line range only.

## Why

The next real patient is **KaotoIO/kaoto**. Its maintainers filed issue #5344 on 2026-12-18: "kaoto-web: two unit tests fail on Windows". One failure is `expected '- route: {}\r\n' to be '- route: {}\n'`, a CRLF case. Kaoto is a Yarn 4 monorepo:

- root `package.json`: `"packageManager": "yarn@4.18.1"`, `"workspaces": ["packages/*"]`, and **no root test script**;
- `.yarnrc.yml`: `yarnPath: .yarn/releases/yarn-4.18.1.cjs` (checked in), `nodeLinker: node-modules`, `enableScripts: false`;
- the failing tests live in `packages/kaoto-web` (Vitest). `packages/ui` has `"test": "vitest run --config vitest.config.mts --coverage"`.

WinShift today assumes the tests run at the repo root and that Yarn means Yarn 1. Two additions are needed.

## Task 1: `packageDir` per patient

Add an optional `packageDir` to `Patient` in `src/night/patients.ts`:

- a relative POSIX path with no `..`, no leading `/` or `-`, and no NUL;
- validated in the same style as the Intake `files` option.

When it is set:

- **Intake** detects the runner and builds the command in `<repo>/<packageDir>`: the package's own `package.json` scripts and devDependencies. The cwd is that directory, and the test file paths in results stay relative to it.
- **Install** still runs once at the repo root, where the lockfile is.
- **The Witness workflow** (`src/witness/workflow.ts`) runs the Linux side in the same `packageDir`. Add it to `renderWorkflow`'s input and validate it again there.
- **Fixer and Inspector** work on the whole repository, so Tirion may edit shared code. The cluster and full-suite reruns use `packageDir`.
- The anti-cheat test-count baseline is the package's suite.

## Task 2: Yarn 2+ (berry) through the repo's own `yarnPath`

In `src/night/manager-binary.ts` and `src/night/install.ts`:

1. If the repo's `.yarnrc.yml` has a `yarnPath:` line, resolve it relative to the repo root. It must stay inside the repo and be an existing `.cjs`/`.js` file. Run it as `process.execPath <abs yarnPath> …`. Parse the line with a plain line split; do not add a YAML dependency.
2. A berry install (packageManager `yarn@2+` or a `yarnPath`) uses `install --immutable` and, unless the patient opts in to scripts, `--mode=skip-build`. Yarn 1 keeps `--frozen-lockfile --ignore-scripts`.
3. Intake runs the package's runner bin from `node_modules/.bin` as today (`nodeLinker: node-modules`). If `nodeLinker` is `pnp`, fail with a clear "Plug'n'Play is not supported" result instead of guessing.
4. The Witness workflow installs with the same berry command on Linux, through the repo's `yarnPath`.

Add `{ "upstream": "KaotoIO/kaoto", "packageDir": "packages/kaoto-web", "notes": "issue #5344: two kaoto-web unit tests fail on Windows" }` to `patients.json`.

## Tests

- `packageDir` validation: `..`, absolute paths, leading `-` and NUL are refused.
- Intake builds the command and the cwd in the package dir. Use a fixture monorepo with a root `package.json` (no test script) and `packages/a/package.json` with a Vitest script and a fake `node_modules/.bin/vitest`.
- The workflow YAML contains the `packageDir` working directory, and renders unchanged without `packageDir`.
- Yarn: `yarnPath` resolved and run under `process.execPath`; a `yarnPath` escaping the repo is refused; berry gets `--immutable --mode=skip-build`; Yarn 1 is unchanged; `pnp` fails clearly.

## Check and commit

- Run only `node --test "test/intake/**/*.test.ts" "test/night/**/*.test.ts" "test/witness/**/*.test.ts"` and `npm run typecheck`, each piped to `Select-Object -Last 15`.
- Commit with `feat: monorepo package directory and Yarn 4 patients`. Do not push.

Sessions here are cut off after about 4–5 minutes by a per-minute token limit. Make each tool call count, and commit as soon as the checks pass. If the work does not fit one session, commit the finished part (Task 2, then Task 1) with a `wip:` message rather than leaving everything uncommitted.

## Status after two cut-off sessions (07:55)

The code is in the tree; see `git status`. Both sessions were cut off while the combined test command ran. Do not re-read or re-check the code. Run the test globs **one at a time**, each piped to `Select-Object -Last 15`:

1. `node --test "test/night/**/*.test.ts"`
2. `node --test "test/intake/**/*.test.ts"`
3. `node --test "test/witness/**/*.test.ts"`

Then `npm run typecheck`. Fix only what fails, then commit at once.
