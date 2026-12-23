# 041: one line of the pull-the-plug script reads wrong

`scripts/pull-the-plug.ts` line 217 prints

    The night process is dead (it left no report.json: true). Restarting it with resume.

"no report.json: true" is a double negative a viewer cannot parse. Print one of two plain sentences instead:

- when there is no `report.json` in the run folder: `The night process is dead before writing its report. Restarting it with resume.`
- when there is one: `The night process is dead, but it had already written a report. Restarting it with resume.`

Also, the resume waits about 10 seconds before it takes over the lock (the stale-lock grace period). Print, right
after the line above, `resume waits for the dead night's lock to go stale (about 10 s), then takes it over.` so a
viewer knows why nothing happens for a moment. Take the number from `LOCK_GRACE_MS` in `src/night/lock.ts` (export it
if it is not exported), never a literal.

## Let a person pull the plug: `--wait-for-kill`

Today the script kills the night itself. Add a flag `--wait-for-kill`: once Tirion is working on the cluster (the
moment the script would kill it now), print

    Tirion is fixing the cluster. Pull the plug yourself, from another terminal:
      Stop-Process -Id <pid> -Force

(on Linux and macOS print `kill -9 <pid>` instead), then wait until that process has exited by any outside means (at
most 10 minutes, then fail with a clear message), and carry on exactly as after the script's own kill: the "dead"
line, the lock line, `resume`, the counts. `--hold-before-kill` is ignored with `--wait-for-kill`. Mention the flag in
the README paragraph about `npm run demo:plug`.

## Tests

Update `test/scripts/pull-the-plug.test.ts` to expect the new wording, and add one test for `--wait-for-kill`: read
the pid from the script's output and kill it from the test with `process.kill(pid, 'SIGKILL')`, then expect exit 0
and the same counts.

## Rules

- Change only `scripts/pull-the-plug.ts`, `test/scripts/pull-the-plug.test.ts`, the README paragraph about `npm run demo:plug`, and (only to export the constant)
  `src/night/lock.ts`.
- `npx tsc --noEmit` passes. Run only `node --test test/scripts/pull-the-plug.test.ts`. Do NOT run the whole suite.
- Never print or commit a token.
- Commit once, message: `feat: pull the plug yourself, and plain words when it is pulled`
