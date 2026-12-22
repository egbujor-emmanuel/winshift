# 025: the SIGKILL e2e test hangs since the night keeps its shift

## What the check showed

At `854420f`, `test/night/night.e2e.test.ts` ("a night killed mid-cluster with SIGKILL resumes and finishes without repeating side effects") times out at 280 s, twice in a row. Before 023 it passed. Cause: `test/fixtures/night-child.ts` runs the real night with `--hours 1` and the real clock, so since 023 the night enters the watch phase after the first pass and sleeps a real 30 minutes per round (`WINSHIFT_WATCH_MINUTES` default) until the stop time, one hour away. The resumed night therefore never ends inside the test. (One earlier run failed instead with "another night is running (pid ...)" at resume; check that this cannot happen once the night ends normally.)

## Task

1. In `test/fixtures/night-child.ts`, pass a virtual clock through the deps `nightCommand` / `resumeCommand` already take (`now`, `sleep`, see `src/night/night.ts:64`): `now()` is `Date.now()` plus an offset, and `sleep(ms)` adds `ms` to the offset and yields with a 1 ms real delay. The night then runs its watch rounds to the stop time in well under a second. Keep every other dep as it is. Do not change product code for this, and do not add an env switch that turns the watch phase off: the e2e test must run the real watch phase.
2. Extend the test's assertions so it proves the watch phase ran after the resume: at least one `watch.round` event, then `night.end` once, and still exactly one Fixer call per cluster, one push and one draft PR.
3. If the "another night is running" failure can still happen (the killed child's pid still answering `process.kill(pid, 0)` for a moment on Windows), make the test wait until that pid is gone before it starts `resume`, with a 10 s limit. Do not loosen the lock itself.

## Check and commit

Run only, one at a time, each piped to `Select-Object -Last 15`: `npm run typecheck`, `node --test test/night/night.e2e.test.ts`, `node --test test/night/watch.test.ts test/night/watch-kill.test.ts`. Commit with `test: the SIGKILL e2e night runs the watch phase on a virtual clock`. Do not push.

Sessions here are cut off after about 4–5 minutes by a per-minute token limit. Read only the two files named above and `src/night/night.ts` lines 55–70; commit as soon as the checks pass.

## Also (left over from 024)

At the top of `renderWorkflow` in `src/witness/workflow.ts` (line 134), run `packageDirProblem` on `input.packageDir` and on the yarn path when they are set, and throw `Error("refusing to render the workflow: packageDir <problem>")` (or `yarnPath ...`). Add one test in `test/witness/workflow.test.ts` that a `packageDir` of `a b` and a `yarnPath` of `.yarn/$(id).cjs` both throw. Add `node --test test/witness/workflow.test.ts` to the checks.

## Status after cut-off 1 (read this first)

The reviewer ran `node --test test/night/night.e2e.test.ts` on the tree at 13:55: it passes (1/1, 50 s) with the virtual clock in `test/fixtures/night-child.ts` and the new assertions. Do not change those two files again and do not rerun that test.

1. Commit them now: `git add test/fixtures/night-child.ts test/night/night.e2e.test.ts prompts/025-e2e-night-virtual-clock.md` and commit with the message above.
2. Then do the "Also" item (`renderWorkflow` re-validation and its test), run only `npm run typecheck` and `node --test test/witness/workflow.test.ts`, and commit it as `fix: renderWorkflow re-validates patient paths`.
