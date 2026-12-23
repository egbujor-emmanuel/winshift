Read AGENTS.md first, then `src/night/night.ts` (142 lines) by range, and the step list in `src/night/patient-flow.ts`.

## Why

`startNight` runs each patient's workflow **once**, logs `night.end` and exits. In the real pre-flight, json-schema took 50 minutes, so a night with three patients ends after about 2–3 hours, whatever `--hours` says. A night shift should keep watch until its stop time, doing real work, the way a team would leave it running.

## Task: after the first pass, keep the shift until `stopAt`

Add a **watch phase** to the night, after the first pass over all patients. It loops until `stopAt` (or until a `stop` file appears in the run folder; see below). Each **round**:

1. **Retry what was deferred.** Clusters that ended `deferred` (rate limit, low disk) or `needs-human` with a Tirion cut-off as the cause are retried through the normal Fixer → Inspector → Reporter path. Each retry is journaled with a round number, so a resumed night never repeats a finished one.
2. **Watch upstream.** For each patient, `git ls-remote` the upstream default branch through the existing absolute git and stripped environment. On a new commit:
   - fetch it and rerun **Intake → flaky → clusters → Witness** on it;
   - diff against the previous pass by test key, and log `watch.new_failures`, `watch.fixed_upstream` and `watch.unchanged` with counts;
   - **new Windows-only clusters** go to the Fixer as usual;
   - a cluster whose tests **now pass upstream** is marked `fixed-upstream`. If it has a draft PR on our fork, add a comment to that PR saying so (our fork only; nothing upstream).
3. **Recheck open draft PRs.** For each accepted cluster with a draft PR, when upstream has moved, rebase the fix branch onto the new upstream head in its worktree. If it rebases cleanly, rerun the Inspector's `cluster-tests` and `anti-cheat`, push with `--force-with-lease` to our fork, and log `pr.rechecked` (still passing, or now failing). A conflict logs `pr.conflict` and leaves the branch alone.
4. **Sleep** until the next round: `WINSHIFT_WATCH_MINUTES`, default 30. Use the night's clock `sleep` in slices of at most 60 s, so the stop time and the stop file are honoured within a minute. Write the heartbeat as now.

When `stopAt` passes, finish the current step, write the morning report (now with the watch rounds: counts per round, new/fixed/unchanged, rechecked PRs) and log `night.end`. A round that is still running at `stopAt` is finished, not cut. A Fixer call is not started after `stopAt`.

A **stop file** `runs/<date>/STOP` ends the shift at the next check, as a clean manual stop. It is logged as `night.stop_requested` and reported.

Everything stays journaled and resumable: a kill during the watch phase resumes in the same round without repeating finished side effects (ls-remote reads can repeat; pushes, PR comments and Fixer runs cannot).

## Tests

Use the fake GitHub server, fake Tirion and a stubbed clock and sleep:

- **Idle rounds:** no upstream change. The night keeps doing watch rounds until `stopAt`, with one `watch.round` event per 30 minutes of fake time, then ends with the report.
- **New upstream commit:** a commit in the fake upstream that fixes one cluster's test and adds a new Windows-only failure gives `watch.fixed_upstream` (1), `watch.new_failures` (1), a Fixer call for the new cluster only, and a fork-only PR comment on the fixed cluster.
- **Deferred retry:** a cluster deferred in pass 1 is retried in round 1 and accepted.
- **Stop file:** writing `STOP` ends the night within one sleep slice.
- **Kill and resume:** a kill in the middle of round 2 resumes round 2 without a second PR comment or a second Fixer run.

## Check and commit

Run the test globs one at a time, each piped to `Select-Object -Last 15`:

1. `node --test "test/night/**/*.test.ts"`
2. `node --test "test/report/**/*.test.ts"`
3. `node --test "test/witness/**/*.test.ts"`

Then `npm run typecheck`. Commit with `feat: the night keeps its shift until the stop time: retries, upstream watch and PR rechecks`. Do not push.

Sessions here are cut off after about 4–5 minutes by a per-minute token limit. Make each tool call count. If it does not fit one session, commit Task steps 1 and 4 (the retry rounds and the sleep) first as `wip:`, then steps 2 and 3.

## Status after cut-off 2 (read this first)

The reviewer checked the tree at 12:16: `npm run typecheck` is clean. Done and in the tree (uncommitted): the round loop with journaled rounds, the 60 s sleep slices and the `STOP` file (`src/night/watch.ts`, `watch-state.ts`), the deferred retry (item 1, `watch-retry.ts`), the report section (`src/report/watch.ts`), and three tests in `test/night/watch.test.ts` (idle rounds, deferred retry, stop file) with the fake world in `test/night/world.ts`. Do not rewrite them.

Do this, in order, and commit after each step so a cut-off loses nothing:

1. Run only `node --test test/night/watch.test.ts` (one file, not the glob; it is slow). If it passes, commit everything as `wip: the night keeps its shift (watch rounds, deferred retry, stop file)`.
2. Item 2 (watch upstream): `ls-remote` per patient through the existing absolute git and stripped env; on a new upstream commit rerun Intake → flaky → clusters → Witness for that patient, log `watch.new_failures` / `watch.fixed_upstream`, send only the new clusters to the Fixer, and post the fork-only PR comment on a fixed cluster's PR (through the Reporter's `assertOwnFork` path). Add the "new upstream commit" test. Commit as `wip: watch upstream commits`.
3. Item 3 (recheck draft PRs): rebase, rerun `cluster-tests` and `anti-cheat`, push with `--force-with-lease` to our fork, log `pr.rechecked` / `pr.conflict`. Add the "kill and resume in round 2" test. Then run the three check globs one at a time and commit with the final message above.
