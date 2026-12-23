# 028: big clones finish, and the witness survives a dropped download

The real night of 2026-12-22 lost two of its three patients to the network, and the retries from 027 did not catch either loss.

1. **KaotoIO/kaoto, prepare step.** The error was `git clone failed: Command failed: …git.exe clone --quiet https://github.com/KaotoIO/kaoto.git …`, raised exactly 300 s after the step started, with no stderr text. `src/witness/git.ts` passes `timeout: options.timeoutMs ?? 300_000` to execFile, so our own timeout killed a large clone on a slow link. Because the kill leaves no stderr, `GIT_POLICY.transient` never matched and nothing was retried. The kill also left `.winshift/patients/kaoto/.git` behind with no HEAD (`git rev-parse HEAD` reports "unknown revision"). The next attempt therefore takes the `updateClone` (fetch) path into a broken repo.
2. **sindresorhus/trash-cli, witness step.** The error was `the witness failed at await: downloading the artifact: network: request to https://productionresultssa14.blob.core.windows.net failed: fetch failed`. `awaitWitnessRun` / `fetchResult` in `src/witness/runs.ts` returns a `network` ApiError as a final `error` result on the first try.

## Do

1. **Clone and fetch timeouts.** In `src/night/install.ts`, add `const CLONE_TIMEOUT_MS = 30 * 60_000` and pass `timeoutMs: CLONE_TIMEOUT_MS` to the `clone` and `fetch` calls in `freshClone` and `updateClone`. Leave every other git call at its current default.
2. **A timeout kill is transient.** In `src/witness/git.ts`, when the execFile error shows our timeout killed the process (`error.killed === true`, or `signal` set with no stderr), make the rejected message say `git <cmd> failed: timed out after <N> s` (N = the timeout in seconds). Add `/timed out after \d+ s/` to `GIT_TRANSIENT` in `src/night/net-retry.ts`. The existing 30/60/120/240 s waits, which never pass stopAt, then apply.
3. **A clone without a HEAD is not a clone.** In `cloneOrUpdate`, when `.git` exists but `git rev-parse --verify --quiet HEAD` fails, the partial directory goes through `removeInside(net.patientsDir, repoDir)` and a `freshClone` follows. Log it as an event, `prepare.partial_clone_removed` with `{ repo }`. Without `net` (tests), throw a clear error rather than deleting anything.
4. **Witness network retries.** In `src/witness/runs.ts`, retry an ApiError of kind `network` from these three calls: listing workflow runs, listing artifacts, and the artifact download. Wait 30, 60 then 120 s between tries, using `options.sleep` and `options.now`, and never past the existing deadline. Return the `error` result only after the last try, with the detail of the last failure. Other kinds behave as they do today.

## Tests (node:test, stubbed runners, no network)

- `git()` with a tiny `timeoutMs` on a command that hangs (for example `node -e "setTimeout(()=>{},10000)"` through a stub file argument, or by stubbing execFile) rejects with a message that matches `/timed out after \d+ s/`, and `GIT_POLICY.transient` accepts that message.
- `cloneOrUpdate` with a stub git: if `.git` exists and `rev-parse --verify HEAD` fails, the directory is removed (only inside patientsDir), a clone is run, and the event is logged. If `.git` exists and HEAD is fine, a fetch is run and nothing is removed.
- The clone and fetch calls receive `timeoutMs: 30 * 60_000`.
- `awaitWitnessRun` with a stub client: a download that fails `network` twice and then succeeds returns `completed`, and sleep was called with 30000 and then 60000. A download that always fails `network` returns `error` after 4 tries. A `forbidden` failure returns `error` at once, with no sleep. A retry wait that would pass the deadline returns `error` without sleeping.

## Rules

- Do not run `winshift night`, `winshift resume` or anything else that touches `.winshift/` or `runs/` in this tree: a real night is running from it.
- Do not run the full `npm test`. Run only the test files you touch or add, one glob at a time (`node --test test/night/install*.test.ts`, and so on); the full suite is run for you afterwards.
- Run `npm run typecheck`.
- Commit with exactly this message: `fix: big clones finish and the witness survives a dropped download`. No Co-Authored-By trailer.
