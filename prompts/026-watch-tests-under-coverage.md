# 026: the two watch tests time out under coverage in CI

## What CI showed

On `ff720f4` (run 51067377035) the `test (ubuntu-latest)` and `test (windows-latest)` jobs pass, but the `sonar` job fails at `npm run coverage` (c8 around `node --test "test/**/*.test.ts"` on Ubuntu), so no fresh coverage reaches SonarQube:

- `test/night/watch-kill.test.ts`: "a night killed in the middle of a watch round resumes it without a second comment or a repeated Fixer run" fails at 82.9 s with `timed out waiting for the Fixer working on the new cluster` (the `waitFor(..., 80_000, ...)` on line 49).
- `test/night/watch-upstream.test.ts`: "a new upstream commit: one fixed cluster (commented on our fork), one new cluster (fixed by the Fixer)" is cancelled at the 290 s test timeout.

Both drive a real night through a first pass and a watch round; under c8 on a shared runner that is several times slower than locally. The product code is not the problem.

## Task

1. Find where the time goes in these two tests (run each once locally with `--test-reporter=spec` and note the gaps between steps). Remove real waits that a fake can answer at once: the fake world's Witness polling, clone and install, and any `sleep` that is not on the night's virtual clock. Keep every assertion.
2. Then give the remaining waits headroom for a slow runner: each `waitFor` limit at least 3× its slowest local time, and each test's `timeout` at least 2× the sum, capped at 600 s.
3. Keep the tests meaningful: they must still run a real child night, kill it with SIGKILL, and resume it.

## Check and commit

Run only, one at a time, each piped to `Select-Object -Last 15`: `npm run typecheck`, `node --test test/night/watch-kill.test.ts`, `node --test test/night/watch-upstream.test.ts`. Commit with `test: the watch tests leave headroom for a slow coverage run`. Do not push.

Sessions here are cut off after about 4–5 minutes by a per-minute token limit. Read only the two test files, `test/night/world.ts` and `test/fixtures/night-child.ts`; commit as soon as the checks pass.

## Also (added 2026-12-22 20:15)

`KaotoIO/kaoto` was removed from `patients.json` in commit e70ac09. `test/night/patients.test.ts:60` ("the shipped starter file is valid") still expects three patients and now fails. Change the expected list to `['hyperjump-io/json-schema', 'sindresorhus/trash-cli']` and run `node --test test/night/patients.test.ts`. Include it in the same commit.
