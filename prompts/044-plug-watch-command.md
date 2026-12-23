# 044: the pull-the-plug demo prints a command a judge can paste

A judge ran `npm run demo:plug` on a fresh clone. The script printed

    Watch it: winshift view --run <TMP>\winshift-plug-1798021467188\work\runs\2026-12-23

and it failed twice: `winshift` is not on the PATH after `npm ci` (nothing links the bin), and PowerShell refuses the
line itself (`The '<' operator is reserved for future use.`) because the profile redaction replaced the temp folder
with a `<...>` placeholder.

## Change

In `scripts/pull-the-plug.ts`, print the command so it runs as pasted from the repository root, in the shell the
judge is using, without showing the user's profile path:

- Use `node bin/winshift.ts view --run "<folder>"`, never bare `winshift`.
- Write the folder relative to the system temp folder through the shell's own variable:
  - on Windows (`process.platform === 'win32'`): `"$env:TEMP\winshift-plug-XXXX\work\runs\<date>"` (PowerShell);
  - elsewhere: `"$TMPDIR/winshift-plug-XXXX/work/runs/<date>"` when `TMPDIR` is set, else `"/tmp/winshift-plug-XXXX/..."`.

  Build it from `path.relative(os.tmpdir(), w.runDir)`, with the platform's separator. Put this in one small exported
  pure function (for example `shellPath(runDir, tmp, platform)`) so it can be unit tested without a run.
- Print the line as `Watch it, from the repository root: node bin/winshift.ts view --run "..."`. It must still go
  through `print` (the redaction), and must come out unchanged by it (there is no profile path left to redact).
- Do the same for the closing line (`The world stays in ...`): show the folder the same way.
- The README paragraph about `npm run demo:plug` mentions "the `winshift view --run ...` command it prints": update
  those words to match.

## Tests

- In `test/scripts/pull-the-plug.test.ts`, change the `Watch it` assertion to expect
  `Watch it, from the repository root: node bin/winshift.ts view --run "` and, on Windows, `$env:TEMP\winshift-plug-`.
- Add a small unit test for the pure function: Windows, with TMPDIR, and without TMPDIR.

## Rules

- Change only `scripts/pull-the-plug.ts`, `test/scripts/pull-the-plug.test.ts` (or one new test file next to it for
  the pure function), and that README paragraph.
- `npx tsc --noEmit -p .` passes. Run only the test files you changed, one at a time. Do NOT run the whole suite.
- Stage only the files you changed, by name (`git add -- <file> ...`), never `git add -A` or `git add .`: other work
  is in progress in this tree.
- Commit once, with the message `fix: the plug demo prints a view command you can paste`. No trailers.
