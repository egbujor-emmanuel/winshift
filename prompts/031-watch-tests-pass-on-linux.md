# 031: the watch tests pass on Linux CI

CI run 51150324812 (commit 801ae4b) passes on `windows-latest`. On `ubuntu-latest`, three tests time out with no other output. Because the `sonar` job `needs: test`, that job is skipped, and `main` has had no SonarQube analysis since 5b9b565. The hackathon rule is "Your main branch must pass the event's SonarQube quality gate", so main has to be analysed again.

- `test/night/watch.test.ts:56`: "a cluster deferred in the first pass is retried in round 1 and accepted" (timed out at 280000 ms)
- the watch-recover test: "a patient whose clone failed in the first pass is recovered in watch round 1 and gets a draft PR" (280000 ms)
- `test/night/watch-upstream.test.ts`: "a new upstream commit: one fixed cluster (commented on our fork), one new cluster (fixed by the Fixer)" (600000 ms)

Other tests in the same files pass on ubuntu: "idle rounds …" in 1.2 s, and "a STOP file ends the night …" in 1.1 s. Those make one fake-Tirion call or none. Every test that hangs needs a second Fixer run, or a retry, inside the watch phase.

## Leads to check first (not proven)

- `src/fix/backoff.ts:51` builds a default backoff on the **real** clock (`setTimeout`, waits of 10/10/20/20 minutes, `stopAt: Infinity`). Any watch-phase path that builds the Fixer without the night's backoff will sleep for real on a rate-limit or cut-off result. Check every caller (`watch-retry.ts`, `watch-recover.ts`, `watch-upstream.ts`, `upstream-pass.ts`, `repair.ts`) and make each one pass the night's clock and stop time.
- Something platform-specific in the fake Tirion (`test/fix/fake.ts`), the git fixtures (`test/night/world.ts`), or a path or line-ending difference that makes the watch phase wait for an event that never comes on Linux.

## Do

1. Find the real cause. Use CI: you may push a branch `ci/linux-watch` to `origin` (our own repo) with a temporary workflow that runs only these three tests on `ubuntu-latest` with `--test-reporter=spec`. On a test timeout, have the world print its last 40 events and the fake Tirion call log. Run it with `gh workflow run` or by pushing, and read the logs with `gh run view --log`. Delete the temporary workflow afterwards; never change `.github/workflows/ci.yml` on main to skip or weaken tests.
2. Fix the cause in `src/` or in the test fixtures (whichever is wrong). Never lengthen a timeout, skip a test or guard it by platform.
3. If a watch-phase path used the real-clock default backoff, add a unit test proving each watch-phase Fixer uses the night's clock and stop time.

## Rules

- Commit with exactly this message: `fix: the watch tests pass on Linux`. No Co-Authored-By trailer.
- Do not push to `main`. Commit locally on main; it is pushed for you after the full suite passes.
- Run only the test files you touch or add, one glob at a time, plus `npm run typecheck`.
