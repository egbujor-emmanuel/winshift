# 036: nothing WinShift prints shows the user's profile

## Why

WinShift already keeps the profile name out of everything it writes to disk (`src/util/redact.ts`, used by export,
view and the diagnostician). The console is the gap. `winshift doctor` prints the Tirion binary path and the
symlink probe's temp path in full, for example `C:\Users\<name>\AppData\Local\Programs\tirion\tirion.exe` and
`C:\Users\<SHORT~1>\AppData\Local\Temp\winshift-doctor-...`. People paste doctor output into issues and record their
terminals, so the console must be as safe as the files.

## Change

1. Redact once, at the CLI boundary: in `src/cli/main.ts`, `run()` passes the `stdout` and `stderr` of every command
   result through `redactProfile` before returning. Every command is covered, including doctor, night, resume,
   report, export, view, witness-run, the usage text and unknown-command errors.
2. Text printed while a command runs (the `announce` line in `src/cli/night.ts`, the `write` callback in
   `src/cli/view.ts`) also goes through `redactProfile`. Do this where the text is written, not by patching
   `process.stdout`.
3. Do not change what any check measures, its status or its exit code. Only the printed text changes. The doctor
   table keeps its column alignment after redaction: compute the widths from the redacted cells.

## Tests

- `test/cli/main.test.ts` (or a new `test/cli/redact-output.test.ts`): a command whose result contains a fake home
  path, in long form and in 8.3 form, comes back from `run()` with `<HOME>` and no trace of the fake name. Use the
  `RedactorOptions` injection (fake `home`, `tmp`, `realpath`) so the test does not depend on the machine.
- `test/cli/doctor.test.ts`: a fake host whose Tirion path and symlink error contain a fake profile path renders a
  table with `<HOME>` and `<TMP>`, and the columns still line up.

## Rules

- Change only `src/cli/*`, the tests above, and nothing in `src/view/dist`, `web/` or the run folders.
- Never print or commit a token. No new dependencies.
- Commit once, message: `fix: redact the profile from everything the CLI prints`

## Test runs (important)

Run only the test files you add or change, one file at a time (`node --test test/cli/<file>.test.ts`), and
`npx tsc --noEmit`. Do NOT run the whole suite and do NOT run `test/night/*` or `test/durable/*`: they take minutes
each and cut your session off. The full suite is run after your commit.
