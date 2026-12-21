Read PRD.md (section "Durability") and AGENTS.md first and follow them exactly.

Omega reference material is in `.reference/omega/` (git-ignored). Read these before writing code, and use only APIs you find there:
- `.reference/omega/cookbook/39-crash-safe-workflow/` (README.md, index.mjs, index.test.mjs): `defineWorkflow`, `AgentWorkflowRunner`, `workflow.checkpointed` events, atomic checkpoint writes, resume in a new process after a kill.
- `.reference/omega/docs/durable-runs.md` sections "Journaled epochs and sagas" and "The runtime journal", and `.reference/omega/docs/durable-runs-options.md`: `runOmegaDurableTaskEpoch`, `FileOmegaDurableTaskJournalStore`, `replayOmegaDurableTaskEpoch`, `planOmegaDurableTaskRecovery`, `compensateOmegaDurableTaskEpoch`, `omegaDurableTaskEpochReceiptToJson`.
- `.reference/omega/docs/known-issues.md`: Omega's `LocalSandbox` refuses network-limited commands on Windows and subagents have partial Windows coverage, so WinShift runs external commands through its own `execFile` tools, never through Omega's sandbox or subagent runner.
The recipes import `@omega/core`; this project must import `@future-agi/omega-core` instead (never install anything from the `@omega` scope).

Task: build WinShift's durability core and prove it survives a hard kill on Windows.

1. Install `@future-agi/omega-core@1.9.0` (exact version) as a dependency.

2. `src/log/events.ts`: an append-only run log. `createRunLog(runDir)` returns `{ event(kind, data) }` that appends one line to `<runDir>/night.log` (`<ISO-8601 UTC> <kind> <short human summary>`) and one JSON object to `<runDir>/events.jsonl` (`{ ts, seq, kind, ...data }`), synchronously, with a monotonically increasing `seq` that continues correctly after a restart (read the last line on open). Never write secrets: drop any field whose name matches /key|token|secret|password/i.

3. `src/durable/checkpoints.ts`: an Omega `onEvent` saver for `workflow.checkpointed` events that writes `<stateDir>/<workflowRunId>/checkpoint.json` atomically (write `.tmp`, then rename; on Windows retry the rename up to 5 times with a short backoff if it fails with EPERM/EBUSY/EACCES, because antivirus and indexers briefly lock new files) and appends a history line to `checkpoints.jsonl`. Plus `readCheckpoint(stateDir, workflowRunId)` returning the saved checkpoint or `undefined`.

4. `src/durable/journal.ts`: side-effect steps as Omega journaled epochs. `runSideEffects({ journalDir, taskId, epochId, steps })` wraps `runOmegaDurableTaskEpoch` with a `FileOmegaDurableTaskJournalStore` rooted at `journalDir`. `planRecovery({ journalDir, taskId, epochId })` wraps `replayOmegaDurableTaskEpoch` + `planOmegaDurableTaskRecovery` and returns the plan as JSON. Every step's idempotency key is derived from the cluster id (`winshift:<repo>:<clusterId>:<stepId>`).

5. `src/durable/shift-runner.ts`: `createShiftRunner({ stateDir, journalDir, tools, log })` returns `{ start(workflow, input, workflowRunId), resume(workflowRunId) }` built on `AgentWorkflowRunner` + `OmegaRuntime` + `ToolRegistry`, saving checkpoints with module 3 and logging every Omega workflow event kind with module 2 (`workflow.step.started`, `.completed`, `.retrying`, `workflow.checkpointed`, …). On `resume`, it reads the checkpoint, logs `resume.from_checkpoint` with the completed and next step ids, then continues. The runner must refuse to start without a durable tool journal (use `requireToolJournal` / `setDefaultToolJournal` or `workflowRunStoreToolJournal` as the reference docs describe), so a missing journal is an error, not the `OMEGA_WORKFLOW_TOOL_JOURNAL_ABSENT` warning.

6. The kill test, `test/durable/kill-resume.test.ts`, the most important deliverable:
   - A test-only workflow (in `test/fixtures/`) with steps `input → reproduce → diagnose → fix → verify → output`, where each tool appends one line `{ step, pid }` to an `effects.jsonl` in a temp dir, and the `fix` tool, when env `WINSHIFT_TEST_HANG_IN=fix` is set, writes `effects.jsonl` and then hangs forever.
   - Start the workflow in a child process (`node test/fixtures/shift-child.ts`, via `execFile`/`spawn` with an argument array), wait until `effects.jsonl` shows `fix` started, then kill the child hard with `child.kill('SIGKILL')` (on Windows this is TerminateProcess). Assert the child died by the kill.
   - Start a second child that calls `resume(workflowRunId)` without the hang variable. Assert: `reproduce` and `diagnose` appear exactly once in `effects.jsonl` (no finished work repeated); `fix` was recovered according to the journal (document in the test which policy applies and assert it); `verify` ran once; the run finished; `events.jsonl` contains `resume.from_checkpoint` with the completed step ids; checkpoint files are valid JSON.
   - A second test: kill during a checkpoint write is simulated by leaving a stale `checkpoint.json.tmp`; resume must ignore it and use the last complete checkpoint.
   This test must pass on Windows (this machine) and must not be skipped on any platform.

7. Tests for modules 2–4 (unit level, temp dirs, no network). Run `npm test` and `npm run typecheck` until both pass. Commit with `feat: Omega durable core with checkpoints, journaled side effects and a Windows kill-resume test`. Do not push.

Keep modules under 300 lines and functions under 50. No `exec`, no shell strings.
