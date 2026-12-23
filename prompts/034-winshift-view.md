# 034: `winshift view`, the night ward board

## Why

WinShift is a CLI. A maintainer starts `winshift night --hours 6` on a Windows PC and goes to bed. Today the only way to see what
the crew is doing is to read `night.log`, and the only thing left in the morning is a plain `report.html`. People who try
WinShift cannot see the crew work, and a judge cannot see the night without reading 249 JSON lines. Build the view that
shows it: live while a night runs, and as a replay of a finished night.

Everything on the page comes from the run's real `events.jsonl` (see `src/log/events.ts`; the kinds in use are listed
at the end). Nothing is made up, sampled or animated without an event behind it.

## What to build

### 1. A pure state reducer: `src/view/state.js`

Plain ES module JavaScript with JSDoc types (the browser loads it as is, so no TypeScript syntax). Add `"allowJs": true`
and `"checkJs": true` to `tsconfig.json` so `tsc --noEmit` checks it.

`export function viewState(events)` takes the parsed events in `seq` order and returns a plain object:

- `night`: `{ date, startedAt, stopAt, endedAt?, hours }` (from `night.start` / `night.end`; `stopAt` = start + hours if
  the start event carries it, otherwise the last event time).
- `heartbeats`: the list of `{ ts, phase }` from `heartbeat` events.
- `gaps`: one per `resume.night` event that is not the first event of the night: `from` is the time of the last event
  before it, `to`/`resumedAt` is the `resume.night` time, and `completedStepIds`, `nextStepIds` come from the
  `resume.from_checkpoint` events that follow it (before the next heartbeat; a list per patient workflow is fine, keep
  the first one for the sentence). This is the plug being pulled. (Heartbeats come every 5 minutes, so silence alone is
  never a gap.)
- `station`: the crew station working right now, one of `intake`, `flaky`, `diagnose`, `witness`, `fix`, `inspect`,
  `report`, `watch`, `idle`, `stopped`, `done`, plus the patient `repo` it works on. Map events to stations:
  `patient.start`/`prepare.done` → intake, `intake.done` → flaky, `flaky.done` → diagnose, `clusters.found` → witness,
  `witness.done` → fix, `repair.fix` → inspect, `repair.inspect` accepted or not → fix (next cluster) or report,
  `pr.opened` → report, `patient.done` → idle, `watch.round` → watch, `watch.round_done` → idle, `night.end` → done.
  A heartbeat's `phase` text may refine it (it reads like `hyperjump-io/json-schema intake`).
- `patients`: one per repo, in the order they started: `{ repo, sha?, tests: { total, passed, failed, skipped },
  flaky: { deterministic, flaky }, witness: { runId, conclusion, windowsOnly, failsEverywhere, notRunOnLinux },
  clusters: [...] , prs: [...] }`.
- each cluster: `{ id, cls, evidence, testCount, tests, fixes: [{ round, status }], inspections: [{ round, accepted,
  failed: [] }], pr?: { number, url, draft, created }, outcome }` where `outcome` is `accepted` (an accepted inspection
  and a PR), `needs-person` (the night ended with no accepted fix), or `working`.
- `watch`: the rounds `{ round, accepted, opened, retried, newFailures, fixedUpstream }` from `watch.round_done`.
- `log`: the last 200 events as `{ ts, seq, kind, text }`, where `text` is a short plain sentence for people (write a
  `describe(event)` for each kind below; unknown kinds fall back to the kind name and its scalar fields).
- `totals`: `{ tests, failed, windowsOnly, clusters, accepted, needsPerson, prs, costMicros? }`.

It must be deterministic and never read the clock. It must accept events that arrive one by one, so also export
`initialState()` and `reduce(state, event)` (immutable: return a new object, never change the input), with
`viewState(events) === events.reduce(reduce, initialState())` in value.

### 2. The page contract, and a plain first page: `src/view/dist/index.html`

The real front end (React, GSAP, three.js) is prompt 035. It is built from `web/` with Vite into ONE self-contained file,
`src/view/dist/index.html` (all JS and CSS inlined), which is committed so users need no build. In this prompt, write
that file BY HAND as a plain placeholder that 035 will replace. The contract both must keep:

- Replay mode: if the page contains `<script type="application/json" id="winshift-events">[...]</script>`, it reads the
  events from there and replays them.
- Live mode: otherwise it opens `new EventSource('/events')` and applies each message (one event JSON per message).
- The placeholder shows, with plain DOM and `textContent` only: the night date, the totals (tests, failed,
  Windows-only, clusters, accepted, needs a person, PRs) and the newest 20 log lines from `describe`. It inlines a copy of
  nothing: it may simply include the reducer by pasting `state.js`'s source into a `<script type="module">` at the
  end of the file — add a test that the pasted copy equals `src/view/state.js` byte for byte so they can never drift (035
  replaces this with a bundle and removes that test).
- SECURITY: event text comes from other people's repos (test names, error messages). Never `innerHTML` with event data.
  Links only when the URL starts with `https://github.com/`.

Also: add `src/view/dist/**` to `sonar.exclusions` in `sonar-project.properties` (it becomes generated, minified code),
and to c8's exclude list if one is configured (add a `.c8rc.json` with `"exclude": ["test/**", "src/view/dist/**",
"web/**", "coverage/**"]` and `"all": false` if there is none). In `AGENTS.md`, under Stack, add one line: "Exception:
the `winshift view` front end lives in `web/` and is built with Vite into `src/view/dist/index.html`, which is committed;
the CLI itself has no build step."

### 3. The server: `winshift view [--date YYYY-MM-DD] [--run <dir>] [--port 4646] [--open]`

`src/cli/view.ts` and `src/view/server.ts`, using only `node:http`:

- Bind to `127.0.0.1` only. Serve exactly these paths: `/` (`src/view/dist/index.html`, read once at start), `/events`
  and `/events.jsonl`. Everything else is 404. No path from the URL ever reaches the file system. Send
  `Content-Security-Policy: default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline';
  img-src 'self' data:; connect-src 'self'` and `X-Content-Type-Options: nosniff` on `/`.
- `/events` is Server-Sent Events: send every existing line of the run's `events.jsonl`, then follow the file (poll its
  size every 500ms with `fs.stat`, read only the new bytes, split complete lines, keep a partial last line until it ends)
  and send each new line as it is written. A `: ping` comment every 15s. Survive the file not existing yet (a night that
  has not started) and the file being written by another process. Stop following when the client disconnects.
- `--run` takes a run folder; `--date` picks `<work>/runs/<date>`; with neither, the newest folder in `<work>/runs` that
  has an `events.jsonl`. Print `WinShift view: http://127.0.0.1:4646/  (watching <run folder with <HOME> redacted>)`.
  `--open` opens the browser with `cmd /c start "" <url>` on Windows only (`execFile`/`spawn` with an argument array,
  never a shell string built from input).
- `winshift night` and `winshift resume` print one more line at start: `Watch the night: winshift view`.
- Add the command to `COMMANDS` in `src/cli/main.ts` and `usage()`.

### 4. A static copy for a finished night: `view.html`

Write `writeStaticView(eventsFile, outFile)` in `src/view/static.ts`: read `src/view/dist/index.html`, insert
`<script type="application/json" id="winshift-events">…</script>` right before `</head>` with the events as a JSON array
(escape every `<` as `\u003c` so no event text can close the script tag). `exportRun` calls it to write `view.html` into
the export folder and lists it in `EXPORT.md` like every other file. Add `winshift view --static <out.html> [--date|--run]`
that calls it directly. Then write `runs/night-2026-12-22/view.html` for the real exported night with
`winshift view --static runs/night-2026-12-22/view.html --run runs/night-2026-12-22`, and add its line to that folder's
`EXPORT.md` without changing any other line (every other file's SHA-256 must stay as it is; check with
`git diff runs/night-2026-12-22/EXPORT.md` that only one line was added).

### 5. README

Add a section "Watch the night" right after the how-to-test commands: `winshift view` while a night runs, the replay link
`https://egbujor-emmanuel.github.io/winshift/runs/night-2026-12-22/view.html`, and a screenshot placeholder line
`![The night ward board](docs/view.png)` (the image is added later). Keep every other README section as it is.

## Tests (node:test, in `test/view/`)

- `state.test.ts`: `viewState` over the real `runs/night-2026-12-22/events.jsonl` gives 2 patients; json-schema has
  13,616 tests, 31 failed, 31 Windows-only, 6 clusters with outcomes accepted ×5 and needs-person ×1 (the DRIVE_LETTER
  one), PRs #1 to #5; trash-cli has 1 cluster, accepted, PR #1; 71 heartbeats; 10 watch rounds; no gaps. `reduce` does
  not change its input (deep-freeze the input in the test). Same state from `viewState` and from reducing one by one.
- `gap.test.ts`: a small synthetic event list with heartbeats, a heartbeat, a 7-minute silence, then `resume.night`, `lock.takeover`
  and `resume.from_checkpoint completedStepIds=[...] nextStepIds=[repair]` gives exactly one gap with those ids; a
  10-minute silence with no resume after it is not a gap.
- `describe.test.ts`: every kind listed below has a sentence; a test name containing `<img src=x onerror=alert(1)>`
  survives as plain text in `describe` output (the page uses textContent; this test pins the text).
- `server.test.ts`: starts the server on port 0 over a temp run folder; `/` returns HTML, `/../package.json`,
  `/%2e%2e/package.json` and `/events.jsonl/../x` are 404; `/events` streams the existing lines, then a line appended to
  the file afterwards arrives within 3s; a half-written line is not sent until its newline arrives; the server's address
  is 127.0.0.1.
- `static.test.ts`: `writeStaticView` output contains the events JSON once, has no `</script>` inside the JSON even when an
  event text contains `</script>`, and needs no network (no `http://` or `https://` in `src=` or `href=` attributes).
- `placeholder.test.ts`: the reducer source pasted into `src/view/dist/index.html` equals `src/view/state.js`; the page
  has no `innerHTML` and no `http://` or `https://` in any `src=` or `href=`.
- Every test that starts a server closes it in `after`. No test waits on a real timer longer than 3s.

## Also fix, in the same commit

`test/fix/fixer.test.ts`, test "a stream failure is retried once in a fresh session…": it passes no `backoff`, so
`runFixer` sleeps the real 10-minute rate-limit wait (`defaultBackoff()` in `src/fix/backoff.ts`). Pass a backoff with a
fake clock whose `sleep` resolves at once and `waitsMs` of `[1, 1, 1, 1]`, as the other backoff tests do. Do not change
any assertion.

## Rules

- Do not change any other behaviour, test or assertion. Do not raise any timeout.
- `npm run typecheck` (or `npx tsc --noEmit`) and `node --test "test/**/*.test.ts"` pass.
- Never print or commit a token. No new network calls anywhere.
- Commit once, message: `feat: winshift view, a live and replayable board of the night`

## Event kinds in use

night.start night.end night.stop_requested patient.start patient.done patient.skipped shift.start prepare.done
prepare.partial_clone_removed intake.done intake.byproducts_excluded install.unlocked flaky.done clusters.found
witness.done repair.fix repair.inspect repair.end cluster.result cluster.fixed_upstream pr.opened pr.conflict pr.rechecked
pr.tidied sonar.gate step.done step.failed step.replayed heartbeat quota.sleep net.retry disk.low lock.takeover
resume.night resume.from_checkpoint resume.already_finished watch.round watch.round_done watch.retry watch.unchanged
watch.new_failures watch.fixed_upstream watch.patient_recovered watch.patient_still_failing workflow.started
workflow.finished workflow.superstep.started workflow.step.started workflow.step.finished workflow.checkpointed

## Test runs (important)

Run only the test files you add or change, one file at a time (`node --test test/view/<file>.test.ts`), and `npx tsc --noEmit`. Do NOT run the whole suite and do NOT run `test/night/*` or `test/durable/*`: they take minutes each and cut your session off. The full suite is run after your commit.
