# WinShift

**Point WinShift at a JavaScript or TypeScript project before bed. Overnight, on a real Windows machine, it:**
1. runs the tests;
2. separates the failures that happen only on Windows;
3. has Tirion fix them;
4. proves each fix on Windows and on Linux, with an anti-cheat check;
5. leaves draft pull requests and a morning report.

It is built with [Tirion](https://tirioncode.com), and its agents run on [Omega](https://github.com/future-agi/omega) (`@future-agi/omega-core` 1.9.0). The quality gate is [SonarQube Cloud](https://sonarcloud.io/project/overview?id=egbujor-emmanuel_winshift).

**Demo video (2:39):** https://youtu.be/3Hkdk2sDjvg

---

## Try it (Windows, about 5 minutes, no keys needed)

You need Windows 10/11, **Node 24+** and **Git for Windows**.

```powershell
git clone https://github.com/egbujor-emmanuel/winshift.git
cd winshift
npm ci
npm run typecheck
node --test test/night/night.e2e.test.ts        # the pull-the-plug test, about 1 minute
npm run demo:plug                               # the same kill and resume, narrated, about 1 minute
node bin/winshift.ts --help
npm test                                        # optional: the whole suite, about 660 tests, about 20 minutes
```

### Watch the night

```powershell
node bin/winshift.ts view                       # while a night runs: the live board at http://127.0.0.1:4646/
node bin/winshift.ts view --open                # the same, and open the browser (Windows)
node bin/winshift.ts view --static view.html    # one file that replays a finished night, no server needed
```

Replay the real night in your browser: <https://egbujor-emmanuel.github.io/winshift/runs/night-2026-12-22/view.html>

![The night ward board](docs/view.png)

### The pull-the-plug test (about 50 seconds)

```powershell
node --test test/night/night.e2e.test.ts
```

To watch it happen, run `npm run demo:plug -- --hold-before-kill 5 --hold-before-resume 4` and, in a second terminal opened in the repository root, the `node bin/winshift.ts view --run "..."` command it prints. Add `--wait-for-kill` to pull the plug yourself: the script prints the `Stop-Process` (or `kill -9`) command for the night's pid and waits up to 10 minutes for you to run it from another terminal (`--hold-before-kill` is ignored then).

The test does what a judge would do by hand:
1. It starts a real `winshift night` process against a local patient repository, a local bare "fork", a fake GitHub API and a fake Tirion.
2. It waits until Tirion is working on a fix, then kills the process with **SIGKILL**.
3. It runs `winshift resume` in a new process.

It then checks that the resumed night:
- took over the stale lock;
- finished every step;
- pushed the patient commit and the fix commit **once each**;
- opened **one** draft PR, on the fork and never upstream;
- did not repeat any finished step.

A second test does the same in the middle of an overnight watch round: `node --test test/night/watch-kill.test.ts`.

### A real night

```powershell
$env:GITHUB_TOKEN = (gh auth token)             # only for this shell; WinShift never logs it
node bin/winshift.ts doctor                     # Node, Git, package managers, Tirion, token, Windows facts
node bin/winshift.ts night --hours 6            # serves the patients listed in patients.json
node bin/winshift.ts resume                     # after a crash, a reboot or a pulled plug
node bin/winshift.ts report --date 2026-12-22   # rebuild the morning report from the log
node bin/winshift.ts export --date 2026-12-22 --out night-log   # a copy with profile paths redacted
```

A real night needs Tirion installed and signed in. WinShift forks each patient into your account and opens draft PRs **only on those forks**.

---

## The 6-hour night (Tue 22 → Wed 23 Dec 2026)

**19:46:28 → 01:46:28 UTC, 6 hours 0 minutes, one process, never touched.** The log contains 249 events, 71 heartbeats and 10 watch rounds. It was exported with `winshift export`, so profile paths are redacted, and `EXPORT.md` holds a SHA-256 for every file on both sides.

- Readable log: [runs/night-2026-12-22/night.log](runs/night-2026-12-22/night.log)
- Machine-readable events: [runs/night-2026-12-22/events.jsonl](runs/night-2026-12-22/events.jsonl)
- Morning report: [report.md](runs/night-2026-12-22/report.md), [report.html](runs/night-2026-12-22/report.html), [report.json](runs/night-2026-12-22/report.json)
- Per-cluster evidence (each fix's diff, the Windows reruns, the anti-cheat result): `runs/night-2026-12-22/<repo>/inspect/<cluster>/<commit>/`

| Patient | Windows run | Linux witness | Result |
|---|---|---|---|
| `hyperjump-io/json-schema` @ `1df42ee` | 13,616 tests, **31 failed** | [run 51154736873](https://github.com/egbujor-emmanuel/json-schema/actions/runs/51154736873): all 31 Windows-only | 6 clusters (29 tests, plus 2 knock-on failures in the same files): 5 accepted, 1 needs a person |
| `sindresorhus/trash-cli` @ `aa34e93` | 5 tests, **5 failed** | [run 51165993824](https://github.com/egbujor-emmanuel/trash-cli/actions/runs/51165993824): all 5 Windows-only | 1 cluster: accepted |

| Cluster | Class | Tests | Outcome | Draft PR (our fork) |
|---|---|---|---|---|
| json-schema `c-a3d8751ae444` | PATH_SEPARATOR (`./src\bundle\…`) | 8 | accepted after 2 rounds | [#2](https://github.com/egbujor-emmanuel/json-schema/pull/2) |
| json-schema `c-7d393fa7fe6e` | OTHER (`expected undefined to match object { status: 'not-a-schema' }`) | 1 | accepted after 2 rounds | [#3](https://github.com/egbujor-emmanuel/json-schema/pull/3) |
| json-schema `c-d8ebed0365c7` | OTHER (`expected undefined to equal 'missing'`) | 2 | accepted after 2 rounds | [#4](https://github.com/egbujor-emmanuel/json-schema/pull/4) |
| json-schema `c-1b0c18325fa1` | SHORT_PATH | 7 | the first Fixer session ended incomplete at 20:03 (needs a person); **watch round 1 retried it and it was accepted at 20:59** | [#1](https://github.com/egbujor-emmanuel/json-schema/pull/1) |
| trash-cli `c-e8a59203d3ee` | OTHER (`AssertionError: t.false()`) | 5 | accepted after 1 round | [#1](https://github.com/egbujor-emmanuel/trash-cli/pull/1) |
| json-schema `c-fc606f283872` | DRIVE_LETTER (`File URL path must be absolute`) | 10 | **needs a person**: Tirion made no change in answer to the findings | — |
| json-schema `c-98caf2ce4673` | OTHER (`Test timed out in 5000ms`) | 1 | accepted, but **we do not count it**: the change raises Vitest's `testTimeout`, which hides a slow test instead of fixing it. Prompt [032](prompts/032-anti-cheat-raised-timeouts.md) extends the anti-cheat (rules `raised-timeout` and `runner-config`) to reject a raised timeout and test-runner config changes. | [#5](https://github.com/egbujor-emmanuel/json-schema/pull/5) |

The night's own report and board list 6 fixes, because they replay the night's log and the night's anti-cheat predates prompt 032. We count 5: PR #5 stays open as a draft only as the record of what the stricter anti-cheat now rejects.

The Reporter checks the fork before it acts. Draft PRs json-schema #1–#4 and trash-cli #1 had first been opened by an earlier, stopped attempt the same day, so this night found them (`pr.opened … created=false` in the log), and pushed its own fix commits to their branches. It did not rewrite their descriptions: each still names the Tirion session and Linux witness run of that earlier attempt. The night's own session ids and witness runs are in [report.md](runs/night-2026-12-22/report.md). Prompt 048 (`58e344a`) fixed this: a later push to an open draft PR now also rewrites its description. PR #5 was created this night.

trash-cli #1 no longer shows this night's commit. The SonarQube nights of 23 Dec (below) repaired the same cluster and pushed to the same branch. Its head is now `b3e4e84`, from the fourth night, and its description matches that commit. This night's fix is [`b95a642`](https://github.com/egbujor-emmanuel/trash-cli/commit/b95a642) (20:51 UTC, `cli.js`).

Tirion's cost for the night was $3.14 across the Fixer sessions; every session id is in the report. The SonarQube check was configured off for both patients this night: SonarQube Cloud's free organisation plan does not serve branch results through the API ("Organization is not allowed to access data from non main branches"), and the check reads those. The check now reads the main branch instead; four short nights with it on are described under [Tirion and SonarQube](#tirion-and-sonarqube).

**Why the night is quiet after 21:00.** All seven clusters were settled by 20:59. Each later watch round (every 30 minutes) checks the upstream repositories for new commits and retries only clusters that were cut short (rate limit, quota, low disk, an incomplete Tirion session): that is how Short path was retried and accepted in round 1. Drive letter is not retried on purpose: Tirion had two full tries and made no change in answer to the Inspector's findings, so the night leaves it for a person instead of spending more on it. Upstream did not move during the night, so rounds 2 to 10 found nothing to do; the heartbeats show the process stayed up.

Two earlier starts on the same day were stopped and are not this log. One lost its clones to a flaky network; the other was a shakedown, restarted to deploy the network fixes it had found.

---

## Why this chore

Most JavaScript projects are written and tested on macOS or Linux, so Windows users are the ones who hit the breakage:
- backslash paths in test expectations, and 8.3 short names (`USERNA~1`);
- `file:` URLs with drive letters and `\r\n` line endings;
- `EBUSY`/`EPERM` file locks;
- `spawn npm ENOENT`, because Windows needs `npm.cmd`;
- inline `NODE_ENV=production` scripts, which `cmd.exe` rejects.

Maintainers without a Windows machine can't reproduce these, so the issues sit open. The patients for this night have open issues of exactly this kind:
- `hyperjump-io/json-schema` (#196, about 30 of 13,616 tests fail on Windows);
- `sindresorhus/trash-cli` (#44, its whole suite fails on Windows).

## How it works

```mermaid
flowchart LR
  I[Intake<br/>Windows run, every failure<br/>with error and stack] --> W[Witness<br/>same suite on Linux<br/>GitHub Actions on our fork]
  W -->|Windows-only failures| D[Diagnostician<br/>clusters by root cause<br/>PATH_SEPARATOR, SHORT_PATH,<br/>DRIVE_LETTER, LINE_ENDINGS ...]
  D -->|cluster card| F[Fixer = Tirion<br/>headless, one git worktree<br/>per cluster]
  F --> X[Inspector<br/>cluster tests, full suite,<br/>anti-cheat, Linux witness,<br/>SonarQube]
  X -->|findings, at most 2 rounds| F
  X -->|accepted| R[Reporter<br/>draft PR on our fork<br/>morning report]
  R --> Wt[Watch<br/>every 30 min until stop time:<br/>upstream moved? new failures?<br/>fixed upstream? retry the rest]
  Wt --> I
```

| Agent | Job | Hands to |
|---|---|---|
| **Intake** | Clones the patient and installs from its lockfile through the right package manager (npm, pnpm, Yarn 1/Berry), with install scripts off. Runs the full suite on Windows with a machine-readable reporter (Vitest, Jest, AVA, Mocha, `node:test`) and records every failure with its error, stack, expected and actual. Reruns failures to set aside the flaky ones. | Witness |
| **Witness** | Pushes the same commit to our fork and runs the same suite on `ubuntu-latest`, then reads the results artifact. A test that also fails on Linux is not a Windows bug and leaves the queue. | Diagnostician |
| **Diagnostician** | Groups the Windows-only failures by root cause. Deterministic rules on the error text come first ([src/classify/rules.ts](src/classify/rules.ts)). Every cluster cites its evidence line and the tests it covers. | Fixer |
| **Fixer (Tirion)** | `tirion --prompt … --format result-json` runs headless in a git worktree on `winshift/<cluster-id>` with the cluster card. It must fix the code or the test's platform assumption, and never skip, delete or platform-guard a test. It retries on rate limits without passing the stop time. | Inspector |
| **Inspector** | The cluster's tests must pass on Windows, and the full suite must show no new failures against the baseline. The **anti-cheat** check ([src/inspect/anti-cheat.ts](src/inspect/anti-cheat.ts)) rejects a lower test count, a deleted test file, new `.skip`/`.only`/`.todo`/`skipIf` or a `process.platform` check, any changed assertion that is not a pure path or line-ending normalisation, any added or raised test or hook timeout (`testTimeout`, `this.timeout`, `jest.setTimeout`, a `timeout` option, `--testTimeout`), and any added or rewritten test runner config (`vitest.config.*`, `jest.config.*`, `.mocharc*`, `ava.config.*`, `.c8rc*`, the runner keys of `package.json`) beyond a pure path or line-ending normalisation. The Linux witness of the fix commit must pass. A failed check goes back to Tirion with the evidence, at most 2 rounds; after that the cluster needs a human. | Reporter |
| **Reporter** | Opens a **draft** PR on our fork only when every check passed. It never merges. It writes `report.md`, `report.html` and `report.json`. | — |

Handoffs are Omega workflow steps with typed payloads ([src/night/patient-flow.ts](src/night/patient-flow.ts)), so the log shows who passed what to whom.

## Durability (Omega)

- **Each patient is an Omega `defineWorkflow`** run by an `AgentWorkflowRunner`, with a checkpoint on disk after every step ([src/durable/shift-runner.ts](src/durable/shift-runner.ts)).
- **Every side effect goes through a durable tool journal** (`FileOmegaDurableTaskJournalStore`). Side effects are a push, a workflow dispatch, a PR, a comment and a Tirion run. The host calls `requireToolJournal()`, so it refuses to run without the journal.
- **Indeterminate steps are reconciled.** If the process died inside a side effect, the restart looks at the world before redoing anything:
  - does the branch exist, and at which commit;
  - is there a witness run for that commit;
  - is a PR already open from `winshift/<cluster-id>`?

  Every journal entry carries an idempotency key of the form `winshift:<step>:<repo>:<cluster-id>:…`, so a finished side effect is never repeated.
- **`night.lock` is taken over** when its process is gone, and the takeover is logged.
- **Every step leaves a line** in `runs/<date>/night.log` (readable) and `runs/<date>/events.jsonl` (machine-readable), and a heartbeat is written every 5 minutes.
- **The night survives a flaky network.** git and installs retry transient failures after 30/60/120/240 s, and big clones get 30 minutes. A patient that failed its first pass is recovered in the next watch round.

## Tirion and SonarQube

**Tirion built WinShift.** The project went from the initial commit on 21 Dec 2026 to 92 commits in three days:
- every feature started as a prompt in [prompts/](prompts/) (50 files, numbered 001 to 048; 012 and 026 were each used twice);
- each prompt was run through headless Tirion sessions; every session's record (session id, outcome, tool calls, tokens, estimated cost) and the chain log that started them are in [runs/tirion-sessions/](runs/tirion-sessions/INDEX.md), redacted, with the SHA-256 of each original;
- a second reviewer then ran the full suite, reviewed the security-sensitive parts and pushed.

**SonarQube Cloud analyses every push to `main`.** CI runs the tests on Ubuntu and Windows, measures coverage with c8, then runs a SonarQube Cloud scan with `sonar.qualitygate.wait=true` ([.github/workflows/ci.yml](.github/workflows/ci.yml)). Since 23 Dec, `main` is protected: nothing merges until the tests on both systems, this scan and SonarQube Cloud's automatic analysis have passed. This applies to admins too, so changes now arrive as pull requests. Each issue SonarQube found became a Tirion prompt and a fix commit you can see:

| Rule | What | Fix |
|---|---|---|
| typescript:S8786 ×3 | regexes that could backtrack | `693b29f` linear-time patterns in the classifier |
| S4036, S2310 | commands found through `PATH`; a loop counter reassigned | `6596a0d` absolute command paths, TAP loop rewritten |
| S3403 | an ambiguous default message | `d5e6d1b` |
| S4036 | package-manager and git paths | `df202da` absolute paths, secrets withheld from installs and from code under repair |
| S2871, S8786 | sort without a compare function; regex | `7f09d55` |
| tssecurity S8707 ×11, S8705; S9383; S8786 ×2; githubactions S6505 ×2; S6845 | a command-line folder reaching the file system and git in the plug demo; an unawaited promise; two regexes; `npm ci` running install scripts | `1b80acd` ([prompt 043](prompts/043-sonar-autoscan-findings.md)): the demo makes its own temp folder, `npm ci --ignore-scripts`; the board's cluster table no longer needs a focusable scroller (`2e91b6c`) |

The repository is also bound to a second SonarQube Cloud project, `egbujor-emmanuel_longshore` (Automatic Analysis, shown as the "SonarCloud Code Analysis" check). It scans the whole tree, `scripts/` and `web/src/` included, and [.sonarcloud.properties](.sonarcloud.properties) tells it what is source, test and generated output. Its gate passes on `main` as well.

**The Inspector also reads SonarQube.** The `sonar` check ([src/inspect/sonar-check.ts](src/inspect/sonar-check.ts), [src/sonar/client.ts](src/sonar/client.ts)) works like this:
1. A separate `sonar` job in the witness workflow analyses the patient commit and then the fix head. Both analyses run on the main branch of a SonarQube project that exists only for the patient's fork, with `sonar.projectVersion` set to each commit, so the fix's analysis has exactly the fix as new code. The job passes the main branch's own name (read once per patient from `/api/project_branches/list`) as `sonar.branch.name`, because the scanner otherwise takes the branch from CI (`GITHUB_REF`) and files the analysis under the witness branch. That job never runs the patient's code. It is not analysed on a branch because the free plan analyses branches but does not serve their results: `Organization is not allowed to access data from non main branches.`
2. The Inspector waits until the newest analysis of the main branch is the one of the fix head (if another analysis replaced it, the check fails instead of reading someone else's gate).
3. It reads the quality gate and the new issues of the main branch through the SonarQube Web API.
4. When SonarQube computes no gate (`NONE`, because the project has no new-code period), the `inNewCodePeriod` filter returns every open issue of the patient as "new", so the check counts only the issues dated after the patient commit (SonarQube dates an issue by SCM blame, so a line the fix wrote is dated at the fix). Older issues are recorded in `sonar.json` as not counted, and the check passes when none is left.
5. A failed gate goes back to Tirion as findings (`<rule> <severity> <file>:<line> <message>`).

It is turned on per patient with a `sonar` entry in `patients.json`, and `winshift doctor` checks that the project and the fork's `SONAR_TOKEN` secret exist.

**Four short nights with the SonarQube check on (23 Dec 2026, trash-cli, 45 minutes each).** Each one is exported under `runs/`:
- [Attempt 1](runs/sonar-2026-12-23-attempt1/EXPORT.md): Tirion patched the cluster, but no analysis ever reached the main branch. The scanner took the branch name from CI and filed both analyses under the witness branch. The night was stopped, and prompt 046 made the job pass the main branch's name.
- [Attempt 2](runs/sonar-2026-12-23-attempt2/EXPORT.md): every analysis landed on main, and SonarQube's findings went back to Tirion three times:

  | Round | Fix head | Tirion changed | SonarQube said | Inspector |
  |---|---|---|---|---|
  | 0 | `130920d` | `cli.js`: Windows glob patterns get forward slashes | gate `NONE`, 3 issues: S8564 (no lockfile), S6505 and S8543 in `.github/workflows/main.yml:20` | rejected |
  | 1 | `090c567` | added `--ignore-scripts` to the workflow | gate `NONE`, 2 issues (S6505 gone) | rejected |
  | 2 | `c2da397` | added a `package-lock.json` and `npm ci --ignore-scripts` | gate `NONE`, 0 issues | rejected: no gate |

  A second pass at the same cluster in the same night (12:13 to 12:21 UTC) ended the same way: its round 0 re-inspected `c2da397` (0 issues, no gate), round 1 went back to `cli.js` alone (`f75c5ef`) and got the same 3 issues, and round 2 (`ea80af4`, the lockfile again) got 0 issues but still no gate. The cluster went to a person.

  The loop worked, but the round 0 rejection was wrong. Round 0 touched only `cli.js`. The three issues were already in trash-cli: SonarQube dates them 2021-01-01 and 2026-02-02 by blame. `/api/qualitygates/project_status` answered `{"status":"NONE","conditions":[],"periods":[]}`: the fork project had no new-code period, so `inNewCodePeriod=true` filtered nothing. Chasing those issues led Tirion to add an 8,000-line lockfile that the maintainer never asked for. Prompt 047 (`36b64cc`) made the check count only issues dated after the patient commit when SonarQube computes no gate. It is step 4 above.
- [Attempt 3](runs/sonar-2026-12-23-attempt3/EXPORT.md): the same patient with 047 in place. Tirion's round 0 fix `7288bdf` changes only `cli.js` (7 lines). SonarQube analysed it on main at 12:37:27 UTC (analysis `f319444b`), still with no gate, and the check counted 0 issues dated after the patient commit. The 3 older issues were recorded as not counted (`sonar.json`). All five checks passed, including the Linux witness [run 51333844710](https://github.com/egbujor-emmanuel/trash-cli/actions/runs/51333844710). It was accepted in one round and pushed to draft [trash-cli #1](https://github.com/egbujor-emmanuel/trash-cli/pull/1) at 12:38 UTC. That PR was already open from 22 Dec, and this night ran before prompt 048, so it left the PR's description as it was.
- [Attempt 4](runs/sonar-2026-12-23-attempt4/EXPORT.md): the same patient with 048 in place. Tirion's round 0 fix `b3e4e84` again changes only `cli.js`. SonarQube analysed it on main at 13:36:48 UTC (analysis `269ba6f0`): 0 issues dated after the patient commit, and the same 3 older issues not counted. All five checks passed (Linux witness [run 51345390801](https://github.com/egbujor-emmanuel/trash-cli/actions/runs/51345390801)), and the fix was accepted in one round. The Reporter pushed it to [trash-cli #1](https://github.com/egbujor-emmanuel/trash-cli/pull/1) and rewrote the description for this commit: its Tirion session, its Linux run, and the line `sonar: passed`.

## Safety

- **Nothing goes upstream.** PRs are drafts on `egbujor-emmanuel/*` forks. `assertOwnFork` runs before every push and every comment, and refuses the upstream repository and any fork that isn't the signed-in user's.
- **Every external command is `execFile` with an argument array and an absolute path.** There are no shell strings, and `PATH` is never searched.
- **The patient's install and tests run without our secrets.** `GITHUB_TOKEN`, `GH_TOKEN`, `SONAR_TOKEN` and API keys are stripped from their environment, and install scripts are off unless a patient opts in.
- **Published logs go through `winshift export`**, which redacts the Windows profile name and temp paths and verifies the copy.

## AI tools used

- **Tirion** (main tool): built WinShift from the prompts in `prompts/`, and is WinShift's Fixer agent at night. It uses Claude through Tirion's Claude Code provider.
- **Claude Code**: wrote the Tirion prompts, ran the full test suite after each Tirion commit, reviewed security-sensitive code, pushed, and watched the night's log.
  When Tirion's provider cut a session off mid-task, Claude Code checked Tirion's partial edits and committed them (prompts 033, 041 and 042). It also made a few small changes by hand, each its own commit: the front end's dependencies when Tirion's `npm install` was blocked (3e8c4bd), pinning `three` (ceb7d5d), a test timing fix (fa3c5d0), two phone layout fixes (4ef2e22, 2a3267b), the README screenshot (5990890), the board fixes after the judges' review (2e91b6c) two test expectations Tirion missed after prompt 045 (d4109e5), and the README and exports of the SonarQube nights (567788d, 7b01a13 and the pull request that adds attempt 4).
- **Firecrawl** (via MCP): research on the hackathon rules, SonarQube Cloud plans and APIs, and the patients' issues.

## License

Apache-2.0. See [LICENSE](LICENSE).
