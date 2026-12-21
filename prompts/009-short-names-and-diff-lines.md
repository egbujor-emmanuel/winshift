Read AGENTS.md first, then `src/classify/rules.ts`, `src/classify/scan.ts`, `src/intake/parse/vitest-evidence.ts` and `test/fixtures/reporters/README.md`.

`test/fixtures/reporters/vitest-evidence-json-schema.json` is the real json-schema suite run through WinShift's own `runIntake` on Windows. It has 30 failures. 17 get a class (8 `PATH_SEPARATOR`, 9 `DRIVE_LETTER`); 13 are `OTHER`. Read the `expected`, `actual` and `diff` of those 13 in the file. They fall into four groups:

1. **8.3 short names (new class `SHORT_PATH`).** Five failures compare a path holding the 8.3 short form of a folder with the long form, for example:
   - expected `file:///C:/Users/USERNA%7E1/AppData/Local/Temp/.../person.json#/nmae`
   - received `file:///C:/Users/User%20Name/AppData/Local/Temp/.../person.json#/nmae`

   This happens because `os.tmpdir()` returns the short name while `fs.realpath`/URL resolution gives the long one. It only happens on Windows.
   - The rule: one side has a path segment matching `NAME~N` (raw `~` or URL-encoded `%7E`, 1–6 characters before the tilde, a digit after). The other side has the same path with a different segment at that position, and the remainder after it is equal.
   - Look at `expected`, `actual` and the `-`/`+` diff lines.
   - Evidence is the short segment, for example `USERNA~1`.
   - Add `SHORT_PATH` to `FailureClass`, and add a short entry to the classifier's doc comment.
2. **Separator differences inside one diff line.** Two `reference-without-target` failures have whole values that differ in other ways, but a `-` line and a `+` line that are identical except for `\` against `/`.
   - Pair each `-` line with the `+` line at the same position in its hunk, and apply the existing separator comparison per pair. Bound the number of lines.
   - Evidence is the backslash token from the pair.
3. **`ERR_INVALID_FILE_URL_PATH` inside the actual value.** In `findSchema > missing > a file that doesn't exist`, the code is in `actual` (a nested `TypeError`), not in the message. The `drive-letter-file-url-error` rule should also scan `actual` and the `+` diff lines.
4. **Knock-on failures** (`expected undefined to equal 'missing'`, `[ 'unknown', 'unknown' ]` against `[ 'found', 'missing' ]`, `SchemaError` shape mismatches). These are consequences of the failures above, with no Windows evidence in their own text. Leave them `OTHER`. Grouping them under a root cause is the Diagnostician's job, not the classifier's. Do not stretch a rule to catch them.

Rule order matters:
- Put `SHORT_PATH` before `DRIVE_LETTER` and `PATH_SEPARATOR`, so a short-name difference is not reported as a separator difference.
- Run the existing tests on the older fixtures, and update any pinned count that changes. State each changed count, with the reason, in your final message.

Every scan must be linear time (`src/classify/scan.ts`). Add an adversarial timing test for each new scan.

Tests:
- In the evidence-fixture test, replace the loose `> 4 classified` check with exact counts per class and per rule on the real fixture.
- List the remaining `OTHER` failures by full name in the test, so a change shows up as a diff.
- Add unit tests for each new rule, using strings copied from the fixture.

## Rules for this session

- Run only `node --test "test/intake/**/*.test.ts" "test/classify/**/*.test.ts"` and `npm run typecheck`. Do not run the full `npm test`, `npm run coverage`, or json-schema's suite.
- No new dependencies.
- Commit with `feat: classify 8.3 short-name paths and separator differences inside diff lines`. Do not push.
