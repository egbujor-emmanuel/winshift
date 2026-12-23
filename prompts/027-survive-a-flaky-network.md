# 027: a dropped connection must not cost a patient the whole night

## What the real run showed

The 6-hour night started at 13:55 UTC on 2026-12-22 (`runs/2026-12-22-attempt1-clone-failed/events.jsonl`). The network was slow (13–15 s per HTTPS request) and dropped connections:

- json-schema: `step.failed` at `prepare`: `git clone failed: error: RPC failed; curl 56 Recv failure: Connection was reset`
- trash-cli: `step.failed` at `prepare`: `git clone failed: fatal: unable to access 'https://github.com/sindresorhus/trash-cli.git/': Empty reply from server`
- Kaoto: the same at `prepare`.

Each patient then ran intake → witness → repair → report as no-ops, and the night went into watch rounds that can never help: `retryDeferred` (`src/night/watch-retry.ts:43`) returns early when the patient has no stored `prepare`/`witness`, and the upstream watch needs a clone. Three seconds of bad network cost all three patients six hours. A minute later `git ls-remote` worked again.

## Task

1. **Retry transient network failures in git.** In the git runner used by `cloneOrUpdate` (`src/night/install.ts`) and by every network git call (`clone`, `fetch`, `ls-remote`, `push`), treat these stderr texts as transient: `RPC failed`, `Connection was reset`, `Connection reset`, `Empty reply from server`, `Could not resolve host`, `Failed to connect`, `Connection timed out`, `Operation timed out`, `early EOF`, `unexpected disconnect`, `remote end hung up`, `SSL_read`, `gnutls`, `HTTP 5\d\d`, `The requested URL returned error: 5\d\d`. Retry up to 4 times after 30, 60, 120 and 240 s through the night's clock (`config.clock.sleep`, so tests stub it), never past the stop time. Before retrying a clone, remove the partial clone directory (only that directory, inside `patientsDir`). Log `net.retry` with the repo, the git subcommand, the attempt and the first stderr line (redacted). An error that is not transient fails at once, as today.
2. **Retry transient install failures once.** If the patient install fails with `ECONNRESET`, `ETIMEDOUT`, `EAI_AGAIN`, `ENOTFOUND`, `socket hang up` or `network` in its output, wait 60 s and run the same install command once more; log `net.retry` the same way.
3. **Recover a patient in the watch round.** A patient whose first pass ended without clusters because a step failed (no stored `prepare`, `intake` or `witness`) is retried at the start of each watch round, through the existing upstream pass (`runPass` in `src/night/upstream-pass.ts`) in a round-scoped store `watch-<round>-recover`, then its Windows-only clusters go through the normal Fixer → Inspector → Reporter path, exactly like new clusters from an upstream commit. Log `watch.patient_recovered` (with the cluster count) or `watch.patient_still_failing` (with the step and error). A recovered patient is not retried again; the report lists it under its patient as usual.

## Tests

- A fake git that fails `clone` twice with `Connection was reset`, then succeeds: the patient goes on to clusters; two `net.retry` events; the waits were 30 and 60 s on the stubbed clock; the partial directory was removed before each retry.
- A non-transient clone error (`Repository not found`) fails at once with no `net.retry`.
- A patient whose clone fails for the whole first pass is recovered in watch round 1, and its cluster is fixed and gets a draft PR on our fork; `watch.patient_recovered` once; a kill and resume inside the recovery pass repeats no side effect.

## Check and commit

Run only, one at a time, each piped to `Select-Object -Last 15`: `npm run typecheck`, `node --test "test/night/install*.test.ts"`, then each new test file by name, then `node --test test/night/watch.test.ts`. Commit after each part works (`wip: ...`), and finish with `feat: the night survives a flaky network`. Do not push.

Sessions here are cut off after about 4–5 minutes by a per-minute token limit. Read only the files named here; commit as soon as each part's checks pass.
