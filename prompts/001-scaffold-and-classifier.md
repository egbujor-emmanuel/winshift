Read PRD.md and AGENTS.md first and follow them exactly.

Task: scaffold the WinShift project and build its first module, the deterministic failure classifier.

1. Scaffold
   - `package.json`: name `winshift`, `"type": "module"`, `"private": true`, `"engines": { "node": ">=24" }`, license Apache-2.0, `bin` `{ "winshift": "./bin/winshift.ts" }`. Scripts: `"test": "node --test"`, `"coverage": "c8 --reporter=lcov --reporter=text node --test"`, `"typecheck": "tsc --noEmit"`. devDependencies: `c8`, `typescript`, `@types/node` (latest versions; run `npm install` to create the lockfile).
   - `tsconfig.json` for type checking only: `noEmit`, `strict`, `module`/`moduleResolution` `nodenext`, `target` `esnext`, `allowImportingTsExtensions`, `erasableSyntaxOnly`, `verbatimModuleSyntax`, include `src`, `test`, `bin`.
   - `.gitignore`: `node_modules/`, `coverage/`, `.winshift/`, `*.log` (but not `runs/`).
   - `bin/winshift.ts`: a tiny CLI entry that prints usage for the commands named in PRD.md ("The night" section) and exits 0 on `--help`, 2 on an unknown command. No other behaviour yet.

2. Module `src/classify/rules.ts`
   Export the type `FailureClass` as a string union of the classes listed in PRD.md (Diagnostician row), and a function `classifyFailure(input: { message: string; stack?: string; expected?: string; actual?: string }): { cls: FailureClass; rule: string; evidence: string }`.
   Deterministic rules only (no model). Each rule has a stable `rule` id and returns the exact substring that matched as `evidence`. At minimum:
   - `PATH_SEPARATOR`: expected and actual differ only by `\` vs `/`; or the message contains a Windows path with backslashes where a forward-slash path was expected.
   - `LINE_ENDINGS`: expected and actual differ only by `\r\n` vs `\n`, or the text contains `\r`.
   - `FILE_LOCK`: `EBUSY`, `EPERM` on unlink/rename/rmdir, `resource busy or locked`.
   - `SHELL_SHIM`: `spawn <name> ENOENT` (npm, npx, pnpm, yarn, node-gyp, or a `./*.js` script), `is not a valid Win32 application`.
   - `INLINE_ENV`: `is not recognized as an internal or external command` where the command looks like `NAME=value`.
   - `SYMLINK_PRIVILEGE`: `EPERM` with `symlink`.
   - `CASE_INSENSITIVE`: paths equal ignoring case but not exactly.
   - `COMMAND_LENGTH`: `ENAMETOOLONG`, `The command line is too long`, `WinError 206`.
   - `DRIVE_LETTER`: a path starting with a drive letter (`C:\`, `D:/`) inside a value compared to a relative path, or `relative path across drives`.
   - otherwise `OTHER` with rule `none`.
   Rules are checked in a fixed, documented order (most specific first). Validate input: throw a `TypeError` with a clear message if `message` is not a string.

3. Tests `test/classify/rules.test.ts` with `node:test` and `node:assert/strict`: at least one positive and one negative case per class, built from these real failures seen on Windows:
   - hyperjump-io/json-schema: expected `"The reference doesn't find a schema. '.reference-without-target-test-urVVZq/missing.schema.json' doesn't exist"`, actual the same with `\missing.schema.json` → `PATH_SEPARATOR`.
   - sindresorhus/trash-cli: test calls `execa('./cli.js', ...)` → error `spawn ./cli.js ENOENT` → `SHELL_SHIM`.
   - create-servekit: `'NODE_ENV' is not recognized as an internal or external command` → `INLINE_ENV`.
   Also a test for the ordering (an input that matches two rules gets the documented one) and for the `TypeError`.

4. Run `npm test` and `npm run typecheck` until both pass. Then commit with message `feat: scaffold and deterministic Windows failure classifier`. Do not push.

Keep functions under 50 lines and the module under 300 lines.
