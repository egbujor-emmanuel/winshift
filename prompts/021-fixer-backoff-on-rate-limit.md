Read AGENTS.md first, then `src/fix/fixer.ts` lines 1–20, 60–100 and 120–190, and `src/night/quota.ts`.

## What the real run showed

On hyperjump-io/json-schema, cluster DRIVE_LETTER (10 tests) ended `needs-human`:

> the Fixer failed at fix-r1-resume: exit 1 …

The round-1 feedback session was cut off by Claude's per-minute rate limit. Tirion prints `provider stream failed: Claude Code stopped before it answered` and the HTTP status is 429. Today the Fixer retries **once**, at once, in a fresh session. That retry was cut off as well, a minute later, so the cluster was given up.

On this machine every build-sized session is cut off after about 4–5 minutes, and the limit clears within roughly 10–20 minutes. One immediate retry is not enough for a 6-hour unattended run.

## Task

1. **Back off, then retry.** A stream-failure attempt (the existing `hasStreamFailure`, or exit ≠ 0 with a 429/`stopped before it answered` in stderr) is retried in a **fresh** session up to **4** times. Wait 10, 10, 20 and 20 minutes before the retries.
   - The wait is a durable sleep through the night's clock, the same `sleep` the quota sleep uses, so a test can stub it.
   - It never sleeps past the night's stop time. If the next retry would start after the stop time, end the cluster as `deferred` (a new status, reported as "rate-limited, retry next night") instead of `needs-human`.
2. **Journal every retry.** Each retry is its own journaled step (`fix-rN-retry-K`), so a killed night resumes after the last finished retry and never repeats one. Each retry's prompt is the original prompt plus the existing handoff (`git diff --stat` of the worktree). Keep every cut-off session id for the report.
3. **No change to the quota path.** A "quota exhausted; resets in …" message still goes through the existing quota sleep.
4. **Report.** `deferred` appears in `report.md`/`report.html`/`report.json` with the count of rate-limit retries, and in the night summary.

## Tests

Use the fake Tirion and a stubbed sleep:

- 2 cut-offs then success → accepted. The sleeps were 10 and 10 minutes, and no call used `--resume` after a cut-off.
- 5 cut-offs → `deferred` after 4 retries.
- A stop time 15 minutes away → `deferred` after the first wait would pass it, with no further Tirion call.
- Kill and resume between retry 2 and retry 3 → retry 3 runs once, and retries 1–2 are not repeated.

## Check and commit

- Run only `node --test "test/fix/**/*.test.ts" "test/night/**/*.test.ts" "test/report/**/*.test.ts"` and `npm run typecheck`, each piped to `Select-Object -Last 15`.
- Commit with `feat: the Fixer backs off and retries fresh on rate limits, and defers instead of giving up`. Do not push.

Sessions here are cut off after about 4–5 minutes by a per-minute token limit. Make each tool call count, and commit as soon as the checks pass.

## Also: SonarQube S8786 in `src/export/verify.ts:17`

Rewrite that regex so no part can match the same text in more than one way, keeping the behaviour. Add a 50,000-character near-miss test that must finish within 100 ms. Add `test/export/**/*.test.ts` to the check globs.

Run the test globs one at a time, each piped to `Select-Object -Last 15`. Running them combined has cut sessions off.

## Status after cut-off 5 (read this first)

Everything above is already written in the tree: `src/fix/backoff.ts`, the retry steps in `src/fix/fixer.ts`, `deferred` in loop/patient-flow/report, the six backoff tests in `test/fix/fixer.test.ts`, and `trimLineEnd` with its tests in `test/export/verify.test.ts`. Do not re-read whole files and do not rewrite any of it.

The only thing left: `npm run typecheck` fails with TS2322 at `src/fix/fixer.ts:180`, because the retry handler returns `{ result: { deferred: true, ...cutOffSession } }`, which is not a `JsonValue`. Wrap it: `return { result: toJson({ deferred: true, ...(cutOffSession === undefined ? {} : { cutOffSession }) }) };`

Then run, one at a time, each piped to `Select-Object -Last 15`: `npm run typecheck`, `node --test "test/fix/**/*.test.ts"`, `node --test "test/export/**/*.test.ts"`, `node --test "test/night/**/*.test.ts"`, `node --test "test/report/**/*.test.ts"`. Fix only what fails. Then commit with the message above.

## Status after cut-off 7 (read this first; it overrides the note above)

The type error is fixed and the reviewer verified the tree at 10:22: `npm run typecheck` is clean; `test/fix` 41/41, `test/export` 3/3, `test/night` 44 pass + 1 skip, `test/report` 13/13. Do not run any tests and do not edit any file. Your only task: `git add src/fix/backoff.ts test/export src prompts/021-fixer-backoff-on-rate-limit.md test/fix/fixer.test.ts` and commit with the message above. Then stop.
