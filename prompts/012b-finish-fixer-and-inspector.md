Read AGENTS.md first, then `prompts/012-fixer-and-inspector.md`: that is the task.

A previous session did most of prompt 012 and was cut off twice by `provider stream failed: Claude Code stopped before it answered`. Its uncommitted work is in the tree:

- modified: `src/intake/command.ts`, `src/intake/exec.ts`, `src/witness/compare.ts`;
- new: `src/witness/flaky.ts`, `src/diagnose/`, `src/fix/`, `src/inspect/`, `test/witness/flaky.test.ts`, `test/diagnose/`, `test/fix/`, `test/inspect/`, `test/fixtures/fake-tirion.mjs`.

Do not start over.

1. **Map what's done.** Read the diff and the new files, list what prompt 012 asks for that is missing or broken, and finish only that.
2. **Change the Fixer's retry rule.** In practice, measured on this machine, resuming a large Tirion session after a stream failure fails again within minutes: two resumes, both dropped, one re-reading 1.67 million input tokens to write 558. So:
   - a `provider stream failed` result is retried **once in a fresh Tirion session**, not with `--resume`;
   - its prompt is the original fix prompt plus a short handoff: the current `git diff --stat` of the worktree, and the note that a previous attempt was cut off and its partial edits are in the tree;
   - keep the old session id in the journal record, for the report;
   - `--resume` stays only for the Inspector's feedback rounds, which are short.

   Test this with the fake Tirion script: first call fails with that stderr, the second succeeds, and the second call's arguments contain no `--resume`.
3. **Check and commit.**
   - Run only `node --test "test/witness/**/*.test.ts" "test/diagnose/**/*.test.ts" "test/fix/**/*.test.ts" "test/inspect/**/*.test.ts"` and `npm run typecheck`.
   - Leave `prompts/014-witness-workspace-isolation.md` untracked.
   - Commit with `feat: flaky rerun, root-cause clusters, Tirion Fixer and anti-cheat Inspector`. Do not push.

Keep this session lean. Read files with ranges when they are long, and don't print whole fixture files.
