Read AGENTS.md first.

SonarQube Cloud (project `egbujor-emmanuel_winshift`, branch `main`) failed the quality gate on the Intake commit (`dce57b4`). The new-code security rating was B because of these open issues:

- MINOR vulnerability `typescript:S4036` `src/intake/exec.ts:38`: Make sure the "PATH" variable only contains fixed, unwriteable directories.
- MAJOR code smell `typescript:S2310` `src/intake/parse/tap.ts:157`: Remove this assignment of "i".

Both matter for WinShift. Intake runs inside other people's repositories, and a repo can put a `taskkill.exe` or `taskkill.cmd` in a directory on `PATH` or in its own `node_modules/.bin`. Any command WinShift starts by bare name can therefore be hijacked.

Task:
1. **S4036.**
   - Start every system command by absolute path. On Windows, build `taskkill.exe` from `%SystemRoot%\System32`, falling back to `C:\Windows\System32` when `SystemRoot` is unset, with `node:path`.
   - Check the rest of `src/` for any other `execFile`/`spawn` of a bare command name (`git`, `taskkill`, `cmd`, `where`, and so on). Fix each the same way, or resolve it once from a fixed location and document why.
   - Keep `process.execPath` for running test runners.
   - Add a test asserting the resolved `taskkill` path is absolute and ends in `System32\taskkill.exe` on Windows.
2. **S2310.** Rewrite the loop in `tap.ts` so the loop counter is not reassigned inside the body, for example a `while` loop with an explicit cursor. Keep the behaviour pinned by the existing TAP tests on the real AVA fixture.
3. Run only `node --test "test/intake/**/*.test.ts" "test/classify/**/*.test.ts"` and `npm run typecheck`. Do not run the full `npm test` or `npm run coverage`.
4. Commit with `fix: absolute system command paths and a TAP loop without counter reassignment (SonarQube S4036, S2310)`. Do not push.
