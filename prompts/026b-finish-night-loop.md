Read AGENTS.md first. Two earlier sessions on this task were cut off by provider rate limits (HTTP 429). Almost all of the work is done and is in the tree, uncommitted. **Do not re-read the whole diff, `prompts/013-reporter-and-night-loop.md` or whole files.** Use the map below and read files only by line range.

## What is in the tree (done)

- `patients.json`;
- `src/night/` (heartbeat, install, lock, manifest, night, paths, patient-flow, patient-steps, patients, quota, repair, store, worktree-deps);
- `src/report/minimal.ts`, `src/cli/night.ts`, edits to `src/cli/main.ts`, `src/fix/fixer.ts`, `src/witness/witness.ts` (`takeOver`), `test/fixtures/fake-tirion.mjs`;
- tests: `test/night/{heartbeat,lock,patients,quota}.test.ts`, `test/night/night.e2e.test.ts`, `test/fixtures/night-child.ts`.

`npm run typecheck` passes. All night unit tests pass.

## The one thing left: the end-to-end test times out

`node --test test/night/night.e2e.test.ts` fails with `timed out waiting for the first Tirion call` after 150 s. The events show:

- `witness` started 21:45:07 and finished 21:46:08: 61 s against the fake GitHub server;
- `repair` started 21:46:08, and the test gave up before Tirion was called.

Likely cause: `src/witness/github.ts` has `DEFAULT_RATE_WAIT_MS = 60_000`, and the client's `sleep` option (line ~120) is not stubbed by `test/fixtures/night-child.ts`, which only stubs `github.fork.sleep` and `github.wait.sleep`.

1. Confirm the cause. Find which request makes the client wait (probably a fake-server response the client treats as a rate limit or retry), with a narrow `grep` and line-range reads of `src/witness/github.ts` and `src/night/patient-steps.ts`.
2. Fix it properly:
   - let the night's deps carry a client `sleep` (or a retry/rate-wait override) down to `createGithubClient`, and stub it in `night-child.ts`;
   - if the fake server's response is wrong for the real API, fix the fake instead;
   - do not lengthen the test timeouts to hide it.
3. Check whether `repair` also waits before the first Tirion call (dependency install, worktree, a second rate wait) and fix that the same way.
4. The e2e test must pass in well under a minute of fake waiting.

## Update after a third cut-off session (22:57)

That session already patched `src/night/patient-steps.ts` to carry the GitHub client's sleep. Now the night gets past the first Tirion call, but the whole test is cancelled at its 280 s limit (`test timed out after 280000ms`).

So the time now goes after the kill: in `resume`, the second Tirion call, the Inspector's Windows reruns, or the second witness.

1. Add a temporary `process.stderr.write` of elapsed time per step in `night-child.ts`, or read the `ts` fields of `events.jsonl` in the test's failure message. Find the slow step.
2. Stub its wait the same way.
3. Remove the temporary timing before committing.

Each session here is cut off after about 4–5 minutes by a per-minute token limit, so make each tool call count. Commit as soon as the e2e test passes.

## Check and commit

- Run only `node --test "test/night/**/*.test.ts" "test/fix/**/*.test.ts" "test/witness/**/*.test.ts"` and `npm run typecheck`. Do not run the full suite.
- Commit all the files listed above (not `prompts/014-*`, `prompts/015-*`, `prompts/026b-*` or `runs/`) with `feat: night loop with quota sleep, heartbeat, lock and resume`. Do not push.

Keep tool output short: pipe test output through `Select-Object -Last 30`.
