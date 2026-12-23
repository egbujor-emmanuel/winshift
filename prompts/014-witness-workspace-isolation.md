Read AGENTS.md first, then `src/witness/workflow.ts` and `test/witness/workflow.test.ts`.

The first real Witness run, on hyperjump-io/json-schema at 1df42ee through our fork, found a bug that the fake-GitHub tests could not see. Run 50889401129 completed, and all 30 Windows failures passed on Linux (`windows-only`). But the comparison also reported 32 **Linux-only** failures, and every one is a WinShift file:

- `.winshift/test/classify/rules.test.ts :: Error: No test suite found in file /home/runner/work/json-schema/json-schema/.winshift/test/classify/rules.test.ts`
- `.winshift/test/durable/journal.test.ts :: Error: Cannot find package '@future-agi/omega-core' imported from .../.winshift/test/durable/journal.test.ts`

The cause: the workflow checks WinShift out into `.winshift/` **inside the patient's workspace**, so the patient's own test runner (Vitest's default include `**/*.test.ts`) collects WinShift's test files as the patient's tests. On another project this could also change real results, for example through a linter, a type check or a coverage threshold run by the test script.

Fix:

1. **Side-by-side checkouts.**
   - Check the patient out to `patient/` and WinShift to `winshift/`, both with `actions/checkout` `path:`.
   - Install the patient's dependencies with `working-directory: patient`, and install WinShift's own dependencies with `npm ci` in `winshift/`, because `witness-run` needs `@future-agi/omega-core`.
   - Run `node winshift/bin/winshift.ts witness-run --project patient --out witness.json` from the workspace root, and upload `witness.json`.
   - Neither tree may sit inside the other.
2. **Tests.**
   - The rendered workflow has two checkouts with distinct `path:` values, neither a prefix of the other, and `--project patient`.
   - Add a regression test named for this bug.
3. **Linux-only guard.** In `src/witness/compare.ts`, any Linux-only failure whose `file` starts with the WinShift checkout directory is a `witness-contamination` problem, reported separately and never counted as a patient failure. This guard is a second line of defence.
4. Run only `node --test "test/witness/**/*.test.ts"` and `npm run typecheck`.
5. Commit with `fix: witness checks the patient and WinShift out side by side so the patient's runner never collects WinShift's tests`. Do not push.
