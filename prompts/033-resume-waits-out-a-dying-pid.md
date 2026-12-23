# 033: `winshift resume` right after a kill works on Windows

Read `AGENTS.md` first and follow it.

## The failure (CI run 51234757965, windows-latest, commit c6197a7)

`test/night/watch-recover.test.ts` › "a night killed in the middle of the recovery pass resumes it without a repeated side effect" failed with `timed out waiting for the recovered cluster accepted after the resume` after 208 s. The watchdog dump shows that the resumed process never wrote a single event: no `resume.night`, no `lock.takeover`.

`resumeNight` writes `resume.night` right after `acquireLock`. So the resume process threw before that and exited with code 2, and the test went on waiting for 200 s, because it only polls `events.jsonl` and never looks at the child it started.

The likely throw is `another night is running (pid N, lock …)` from `src/night/lock.ts`. On Windows a process that was just killed can still answer `process.kill(pid, 0)` for a short time after its parent saw it exit. `test/night/night.e2e.test.ts` already works around this by waiting until the killed pid stops answering before it starts `resume` (`pidAnswers`, lines ~108–135). `watch-recover.test.ts` does not.

The same can happen to a person: kill a night on Windows, run `winshift resume` at once, and get "another night is running" for a night that is dead.

## What to change

1. **The lock waits out a dying holder.** In `src/night/lock.ts`, when the holder's pid answers as alive, check again every 250 ms for up to `LOCK_GRACE_MS = 10_000` before throwing `another night is running`. A holder that is still alive after the grace period is refused exactly as today. Make the wait injectable (`sleep`, and `now` or an attempt count) through `LockOptions` so the tests run without real waiting. Keep the function under 50 lines (split out a helper).
   - Unit tests in `test/night/lock.test.ts` (or the existing lock test file): a holder that answers alive twice and then dead is taken over (`tookOverFrom` set); a holder that stays alive through the grace period is refused with the same message as today; the check runs at most `LOCK_GRACE_MS / 250 + 1` times.
2. **Tests that kill and resume wait for the pid and watch the child.** Find every test that SIGKILLs a night child and then starts `resume` (`grep -rn "SIGKILL" test/`). In each one:
   - wait until the killed pid stops answering before starting `resume`, the way `night.e2e.test.ts` does. Move `pidAnswers` and the wait into a shared helper in `test/night/world.ts` or `test/fixtures/child-process.ts`, so the e2e test and the others use the same code;
   - make every `waitFor` that waits on a resumed child fail at once if that child exits first, with the child's exit code, stdout and stderr in the error. A helper such as `waitForOrExit(check, child, timeoutMs, what)` is fine.
3. Do not change what any test asserts, and do not raise any timeout.

## Check before you commit

- `npm run typecheck`
- `node --test test/night/watch-recover.test.ts test/night/night.e2e.test.ts` and the lock tests, then the full `npm test`.

Commit with the message `fix: resume waits out a just-killed night's pid on Windows` (no co-author or AI trailer).
