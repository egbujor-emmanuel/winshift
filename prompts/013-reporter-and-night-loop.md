Read AGENTS.md first, then the Reporter row, the "night commands" and the morning report sections of PRD.md. Also read:

- `src/durable/shift-runner.ts`, `checkpoints.ts` and `journal.ts`;
- `src/log/events.ts`;
- the previous commit's `src/witness/flaky.ts`, `src/diagnose/cluster.ts`, `src/fix/fixer.ts` and `src/inspect/inspector.ts`.

Build the Reporter and the night loop. The 6-hour unattended run starts tonight on this code, so survival matters more than polish.

## 1. `patients.json`

- **Schema:** `[{ upstream: "owner/repo", sha?: string, notes?: string }]`.
- **Validate it** with clear messages.
- **Ship a starter file** at the repo root with `hyperjump-io/json-schema` and `sindresorhus/trash-cli`.

## 2. Night loop (`src/night/night.ts`), on the existing Omega shift runner

For each patient, in order:

1. **Clone or update** the patient into `.winshift/patients/<repo>` with `git` (absolute path resolved once and documented), and **install dependencies** from the lockfile through the resolved package manager.
2. **Intake.**
3. **Flaky rerun.**
4. **Clusters.**
5. **Witness**, for the Windows failures, once per patient commit.
6. **For each cluster:** Fixer, then Inspector.
7. **Reporter.**

Every step is a checkpointed workflow step; side effects go through the journal with idempotency keys. Rules for the loop:

- **Stop time:** `--hours N` sets the stop time. The loop never starts a new cluster after it, and finishes or checkpoints the one in progress.
- **Quota:** when the Fixer returns `quota-exhausted`, write a `quota.sleep` event with the reset time, sleep until then plus 2 minutes (in slices of at most 60 s, checking the stop time), and continue. If the reset is after the stop time, mark the remaining clusters `deferred-quota` and go to the report.
- **Failures:** any thrown error in a step becomes a recorded `step.failed` event and the loop moves to the next cluster or patient. The loop itself never exits non-zero except on invalid input.
- **Heartbeat:** write one `heartbeat` event every 5 minutes with the current phase, so a silent hang shows in the log.
- **Lock:** keep a lock file under `.winshift/state/`, so two nights never run at once. A stale lock, whose pid is not alive, is taken over and logged.

## 3. Log and report

- **Run directory:** everything goes to `runs/<YYYY-MM-DD>/`. `night.log` is human-readable lines and `events.jsonl` is the machine record.
- **Redaction:** both use `src/log/events.ts` redaction; tokens and keys never appear.
- **Morning report:** `report.md`, `report.html` and `report.json`, built only from `events.jsonl` and the evidence files, so `winshift report` can rebuild it at any time. It contains:
  - per patient: totals, flaky list, clusters with class and evidence, fix result and why;
  - Tirion cost per cluster;
  - the timeline, including quota sleeps and any `step.failed`.

  The HTML is one static file with inline CSS, no scripts, readable on a phone.

## 4. Reporter (`src/report/reporter.ts`)

For an accepted cluster, open a **draft** pull request on **our fork only**, base = the fork's default branch, head = `winshift/<cluster-id>`.

- **The body** has the class, the failing tests, the Windows before/after, the Linux witness run link, the anti-cheat results and the Tirion session id.
- **Idempotent:** search for an open PR from that head first.
- **Never against the upstream repository;** assert the owner is the authenticated user and test that assertion.
- **Never merge.**

## 5. CLI

- `winshift night --hours <n> [--patients patients.json]` runs the loop.
- `winshift resume` continues the latest unfinished night from its checkpoint.
- `winshift report [--date YYYY-MM-DD]` rebuilds the report.
- `winshift doctor` checks:
  - Node version;
  - git and package managers resolvable;
  - Tirion binary present;
  - `GITHUB_TOKEN` set (value never printed);
  - the Windows facts: long paths enabled (`HKLM\SYSTEM\CurrentControlSet\Control\FileSystem\LongPathsEnabled` via `reg.exe` by absolute path), symlink privilege (try creating one in a temp dir), and `git config core.autocrlf`.

  It prints a table and exits 1 if anything required is missing.

## Rules for this session

- **Tests:** no network, real Tirion or real GitHub. Use temp directories, the fake Tirion script, and the fake GitHub server from `test/witness/server.ts`.
- **Required end-to-end test:** a night over one tiny local patient, a bare git repo in a temp dir, with fake Tirion and fake GitHub. It must reach a report, be killed mid-cluster with SIGKILL in a child process, then `resume` must finish without repeating completed side effects. Reuse the approach in `test/durable/kill-resume.test.ts`.
- **Commands:** run only `node --test "test/night/**/*.test.ts" "test/report/**/*.test.ts" "test/cli/**/*.test.ts"` and `npm run typecheck`.
- No new dependencies. Modules under 300 lines.
- Commit with `feat: night loop with quota sleep, heartbeat and resume; draft-PR Reporter and morning report`. Do not push.
