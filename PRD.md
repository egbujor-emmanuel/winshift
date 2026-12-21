# WinShift — product requirements

Source of truth for the build. Tirion builds from this file; `AGENTS.md` holds the rules for how.

## One sentence
Point WinShift at a JavaScript or TypeScript project before bed; overnight, on a real Windows machine, it runs the tests, finds the failures that only happen on Windows, has Tirion fix them, proves every fix on Windows, on Linux and in SonarQube, and leaves draft pull requests and a morning report.

## The chore
Most JavaScript projects are written and tested on macOS or Linux. Windows users hit the breakage: backslash paths in test expectations, `\r\n` line endings, `EBUSY`/`EPERM` file locks, `spawn npm ENOENT` because Windows needs `npm.cmd`, `NODE_ENV=production node app.js` scripts that `cmd.exe` rejects, symlinks that need a privilege, case-insensitive file names, command lines longer than 8,191 characters. GitHub holds about 22,000 issues saying "does not work on windows". Maintainers without a Windows machine can't reproduce these, so the issues wait. Detect-only scanners exist; nothing reproduces the failure on real Windows, fixes it, and proves the fix on both platforms.

## Patients (real repositories, forked to `egbujor-emmanuel/*`)
Selected from open issues filed by their own maintainers in December 2026 (ground truth for the morning report):
- `sindresorhus/trash-cli` #44: tests fail on Windows (backslash paths in globby, direct `./cli.js` execution).
- `hyperjump-io/json-schema` #196: 19 tests fail on Windows; relative paths across drives.
- `HassanAarish/create-servekit` #13: generated `npm test` fails, `'NODE_ENV' is not recognized`.
- `manjunathhk/social-card-generator` #97: tests fail on Windows checkouts (CRLF).
- more added by the Intake agent's patient check (see `patients.json`).
WinShift never opens a pull request on an upstream repository by itself. It opens draft PRs on our forks; a person decides what goes upstream.

## The crew (Omega agents, one job each)
| Agent | Job | Hands to |
|---|---|---|
| **Intake** | Clone or update the fork, detect the package manager and test runner, install from the lockfile, run the full suite on Windows with a machine-readable reporter (`node --test` TAP/JSON, Vitest JSON, Jest `--json`, Mocha JSON). Record every failing test with its error and stack | Witness |
| **Witness** | Run the same suite on Linux: dispatch the fork's `winshift-witness.yml` GitHub Actions workflow on `ubuntu-latest` and read its results artifact. A test that fails on Linux too is not a Windows bug and leaves the queue as `NOT_WINDOWS` | Diagnostician |
| **Diagnostician** | Group the Windows-only failures by root cause and classify each cluster: `PATH_SEPARATOR`, `LINE_ENDINGS`, `FILE_LOCK`, `SHELL_SHIM`, `INLINE_ENV`, `SYMLINK_PRIVILEGE`, `CASE_INSENSITIVE`, `COMMAND_LENGTH`, `DRIVE_LETTER`, `OTHER`. Deterministic rules on the error text first, the model only for what the rules can't place. Every cluster cites evidence: error line, `file:line` of the failing frame, and the tests it covers | Fixer |
| **Fixer (Tirion)** | Tirion runs headless in a git worktree on branch `winshift/<cluster-id>` with the cluster card: failing tests, errors, evidence, the class and its known-good fix pattern. It must fix the code or the test's platform assumption, never skip, delete or platform-guard a test | Inspector |
| **Inspector** | Re-run the cluster's tests on Windows (must pass), the full suite on Windows (no new failures), the anti-cheat check (test count not lower; no new `.skip`, `.only`, `todo` or `process.platform` early return in test files), then push and wait for the Linux witness run (must pass) and the SonarQube Cloud analysis of the branch (quality gate must pass, read through the Web API). A failure goes back to Tirion with the evidence, at most 2 rounds, then the cluster is `NEEDS_HUMAN` | Reporter |
| **Reporter** | Opens a **draft** PR on the fork only when Windows, Linux and the quality gate all pass. Never merges. Writes the morning report | — |

Every model-backed agent states its reasoning in the event log. Handoffs are explicit Omega workflow steps with typed payloads, so the log shows who passed what to whom.

## Durability (the pull-the-plug test)
- One Omega durable workflow per cluster: checkpoints on disk after every step (`.winshift/state/`), resumed by a new process.
- A durable tool journal for every side effect; `requireToolJournal()` so the host refuses to run without one.
- **Indeterminate step reconciliation:** if the process died inside a side effect (Tirion running, a push, a workflow dispatch, a PR create), on restart look at the world before redoing anything: does branch `winshift/<cluster-id>` exist and with which commits, is there a witness run for that commit, is there a PR whose body carries idempotency key `winshift:<repo>:<cluster-id>`, did the Tirion session finish (`--resume <session_id>`). Log what was found, then continue from there.
- Finished clusters are never processed twice (state file, journal and idempotency key).
- Every step appends a timestamped line to `runs/<YYYY-MM-DD>/night.log` (readable) and `runs/<YYYY-MM-DD>/events.jsonl` (machine-readable).

## Calibration (why a team can trust it)
Replay Windows fixes that maintainers already merged, where the right answer is known: find closed issues about Windows test failures with a linked merged PR, check out the PR's parent commit, run the crew, compare with the maintainers' fix (same tests turn green; changed files overlap). Calibration fills idle time in the night and its score goes in the morning report.

## The night
`winshift night --hours 7` runs the shift over `patients.json`: Intake and Witness per patient, clusters through the crew, calibration in idle time, stop at the end time, write the morning report. `winshift resume` continues an interrupted shift. `winshift report` rebuilds the report from the logs. `winshift doctor` checks keys, tools, Windows facts (long paths, symlink privilege, Git `core.autocrlf`) and model reachability.

## Morning report
Short and honest:
- **Fixed, proven on both platforms:** draft PR links with Windows, Linux and gate status, and the upstream issue each one answers.
- **Needs you:** the exact question for the maintainer, with evidence.
- **Not a Windows bug:** tests that also fail on Linux.
- **Incidents:** crashes, restarts, provider outages and what was reconciled.
- **Calibration:** how many replays matched the maintainers' own fix.
Outputs: `runs/<date>/report.md`, a one-page `report.html`, `report.json`.

## Models (zero budget)
A provider pool with failover, because any single free endpoint can go down (Gemini's free tier returned 503 on every model on 2026-12-21):
- Tirion and the Diagnostician: NVIDIA NIM free endpoints, Google Gemini free tier, FreeInference, through Tirion provider profiles and Omega `openai-compatible:`/`google:` providers.
- Every model call is rate-limited and retried with backoff; a 429 or 503 moves to the next provider and never crashes the shift. Provider switches are logged as incidents.

## Quality
- TypeScript on Node 24 (type stripping, no build step), `node:test` tests, coverage with c8 to lcov, SonarQube Cloud analysis in GitHub Actions on every push to main; the quality gate stays green.
- No shell strings: every external command through `execFile` with an argument array (on Windows, `.cmd` shims are resolved explicitly, which is itself one of WinShift's fix patterns). Secrets only from the environment, never logged.
