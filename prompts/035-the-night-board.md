# 035: the night board, a real front end for `winshift view`

## Why

Prompt 034 built the data (`src/view/state.js`), the server (`winshift view`), the static copy (`view.html`) and a plain
placeholder page at `src/view/dist/index.html`. This prompt replaces the placeholder with the real board. It is the first
thing a maintainer, a judge or a video viewer sees of WinShift. It must look made for this product by a design studio,
not like a template: no generic SaaS card grid, no gradient washes, no glowing purple, no emoji, no stock dashboard.

Everything on it comes from the run's real events through `viewState` / `reduce`. Nothing is invented, sampled or
animated without an event behind it.

## Stack (the front end only; the CLI keeps having no build step)

`web/` is its own package (`web/package.json`, `private: true`, all `devDependencies`, its own lockfile). Install:

```
npm --prefix web i -D vite@7 @vitejs/plugin-react@5 vite-plugin-singlefile typescript@5 react@19 react-dom@19 @types/react@19 @types/react-dom@19 tailwindcss@4 @tailwindcss/vite@4 gsap @gsap/react lenis three @types/three @react-three/fiber@9 lucide-react clsx tailwind-merge
```

(These versions are already in the npm cache and build together: a test build of React + R3F + GSAP + Tailwind with
`vite-plugin-singlefile` gives one 1.2 MB html file. If npm reports `allow-scripts` for esbuild, the build still works.)

- `web/vite.config.ts`: plugins `react()`, `tailwindcss()`, `viteSingleFile()`; `root: 'web'`-relative; `build.outDir:
  '../src/view/dist'`, `emptyOutDir: true`; allow importing `../src/view/state.js` and `../src/view/timeline.js`.
- Scripts in `web/package.json`: `dev`, `build` (`tsc --noEmit -p . && vite build`), `typecheck`.
- Root `package.json`: add `"build:view": "npm --prefix web run build"`. Root `tsconfig.json` must NOT include `web/`
  (web has its own `web/tsconfig.json`, strict, `jsx: react-jsx`).
- Commit `web/` source, `web/package-lock.json` and the built `src/view/dist/index.html`. Add `web/node_modules/` and
  `web/dist/` to `.gitignore`.
- GSAP for all motion, with `useGSAP()` from `@gsap/react` (`gsap.registerPlugin(useGSAP)`). Lenis for smooth scroll,
  synced to GSAP: `lenis.on('scroll', ScrollTrigger.update); gsap.ticker.add((t) => lenis.raf(t * 1000));
  gsap.ticker.lagSmoothing(0)`. Under `prefers-reduced-motion: reduce`: no Lenis, no tweens, the 3D scene renders one still
  frame, values change in place.
- No network at runtime: no CDN, no web fonts, no analytics, no remote images. The page must work opened from disk.

## Shared logic in plain JS, tested by node:test

Put every derivation the page needs in `src/view/timeline.js` (plain ES module + JSDoc, like `state.js`, so Sonar and c8
see it and `node --test` tests it). React components only render what these functions return:

- `stateAt(events, t)`: the `viewState` of the events with `ts <= t`. Make scrubbing cheap: keep a checkpoint of the
  reduced state every 25 events and reduce forward from the nearest one (`checkpoints(events)` builds them once).
- `nightBounds(events)`: `{ start, end }` in ms (the `night.start` time to `night.end`, or to the last event while live).
- `agentSpans(events)`: the work of each of the seven agents as spans `{ agent, repo, clusterId?, start, end, status,
  label, detail, attempt? }`, from the events: Intake = `patient.start`/`prepare.done` to `intake.done` (detail
  "13,616 tests, 31 failed"); Flaky rerun = `intake.done` to `flaky.done` ("31 failed again, 0 flaky"); Diagnostician =
  `flaky.done` to `clusters.found` ("6 causes"); Linux witness = `clusters.found` to `witness.done` ("31 pass on Linux:
  Windows-only", with the GitHub Actions run id); Fixer = previous event of that cluster to `repair.fix` (status from the
  event, `attempt` counting rounds for the same cluster); Inspector = `repair.fix` to `repair.inspect` (detail: accepted,
  or the failed checks, e.g. "rejected: anti-cheat"); Reporter = `repair.inspect` accepted to `pr.opened` ("draft PR #2").
  Watch rounds are spans on the Reporter's row with label "watch round N".
- `handoffs(spans)`: `{ from: spanIndex, to: spanIndex }` for each hand-off between consecutive agents on the same
  patient or cluster, for the connector curves.
- `pulses(events)`: one `{ t, repo }` per `heartbeat` event, plus `gaps` from `viewState` (the plug being pulled).
- `markers(events)`: `{ t, repo, kind: 'cluster' | 'fix' | 'accepted' | 'pr' | 'needs-person' | 'rejected', label }`.
- `splitEvidence(text)`: splits a string into parts `{ text, kind: 'plain' | 'backslash' | 'drive' }` so the page can
  paint every `\` and every drive letter (`C:`, `E:`) on its own.

Tests in `test/view/timeline.test.ts` over the real `runs/night-2026-12-22/events.jsonl`: `stateAt(events, end)` equals
`viewState(events)`; `stateAt` at the time of the first `pr.opened` has exactly one PR; `agentSpans` gives an Intake, Flaky,
Diagnostician and Witness span per patient, 12 Fixer spans in total (one per `repair.fix`), Inspector spans with the
real failed checks, and 6 Reporter PR spans; every handoff points forward in time; `splitEvidence('./src\\bundle\\x')`
gives two backslash parts; `checkpoints` + `stateAt` at 50 random times equals reducing from scratch (seeded loop, no
`Math.random`).

## Design system (write it to `web/DESIGN_SYSTEM.md` first, then build to it exactly)

Subject: a night shift on a hospital ward, where the patients are open source repos and the crew are agents. WinShift
already says "patients", "Intake", "Diagnostician", "Witness", "Inspector". The board is the ward's night board.

- Palette (exact): night ink `#0F1B2D` (page), ward wall `#16263D` (panels, 1px border `#22354F`), chart paper
  `#EEF2F5` (patient charts: the ONE light surface, with ink text `#13202F`), dawn `#F2A93B` (the heartbeat, the playhead
  and the agent at work, nothing else), Windows fail `#E0524A`, Linux pass `#4C9BE8`, slate `#8DA2B8` (secondary text on
  dark), muted ink `#5B6B7C` (secondary text on chart paper). Every text/background pair at least 4.5:1.
- Type: `"Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif` everywhere, and `"Segoe UI Variable Display"` for
  the few large numbers; `"Cascadia Mono", "Cascadia Code", Consolas, ui-monospace, monospace` ONLY for evidence strings,
  test names, paths, SHAs, run ids and the log. These are the faces Windows ships: this is a Windows tool. Scale (px): 13,
  15, 18, 24, 40, 64. Body 15/1.5. Numbers use `font-variant-numeric: tabular-nums`.
- Words: sentence case everywhere. No all-caps labels, no eyebrow labels above headings, no strings joined with middle
  dots, no arrows appended to buttons or links, no exclamation marks. Name things the way a maintainer would: "Replay the
  night", "Open draft PR #2", "Needs a person".
- Shape: panels have radius 6px; chart paper has radius 2px and a hard 1px edge, like a clipboard sheet; buttons radius
  4px. No drop shadows except one: the chart paper sits on the wall with `0 1px 0 #0A1422`.
- Motion: one orchestrated moment (the night drawing in, below). Everything else is a response to the playhead or to a
  click, 160–240ms, `power2.out`, transform and opacity only.

## The page, top to bottom (left aligned, max width 1440px, 32px gutters; one column under 900px)

### 1. The night (hero, the memorable thing): a real three.js scene, `web/src/night/NightScene.tsx`

A `@react-three/fiber` `<Canvas>` 100% wide, 520px tall (360px under 900px), `dpr={[1, 2]}`, `frameloop="demand"`
(invalidate when the playhead moves or a tween runs).

- The six hours of the night run left to right along the x axis as a long dark ward floor (a plane in night ink with a
  faint grid of hour lines in `#22354F`, labelled 19:46 … 01:46 with HTML overlays, not 3D text). The camera sits low and
  to the front, looking along the axis at about 20° so the night recedes slightly into depth, and dollies smoothly (GSAP
  on the camera position) to keep the playhead a third of the way from the right.
- One lane per patient, side by side in depth (json-schema in front, trash-cli behind). On each lane, the heartbeat: an
  ECG-shaped line (a `THREE.Line` / `Line2`-free `BufferGeometry` with a flat baseline and one sharp spike per `pulses()`
  entry) in dawn amber, drawn only up to the playhead (update the draw range, not the geometry). During a gap it is a flat
  red line and the lane's light drops.
- Markers stand on their lane at their time as thin light columns (an `InstancedMesh` of boxes, one draw call): cluster
  found in slate, a Tirion fix in dawn, accepted in Linux blue, needs a person in Windows red, rejected as a short red
  stub. A `pr` marker is a taller blue column with an HTML label "PR #2" that links to the real PR. Columns grow from 0
  height (scale.y) as the playhead passes them.
- The sky: the scene background moves from night ink at the start of the night to a dim dawn (`#2A2F45` blending towards
  `#5A4636` at the very top edge only) at the end, as a function of the playhead. Subtle, not a sunset.
- A gap (the plug pulled): the whole scene desaturates for the gap's span, the heartbeat goes flat red, and an HTML
  overlay reads "Night stopped at 21:04. Down for 1 min 12 s." then "Resumed from the checkpoint: intake, flaky rerun,
  diagnose and witness kept. Repair next." built from the gap's real step ids and times.
- The orchestrated moment: on first load the floor fades up, then the heartbeat draws from the left to the current
  playhead in 1.6s, then the columns rise in order. Once. Never again on scrub.
- Overlay (HTML on top of the canvas, top left): "WinShift" and "Night of 22 December, 19:46 to 01:46 UTC" (from
  `nightBounds`). Top right: a "Live" badge with a dawn dot in live mode, or the replay controls in replay mode.
- Fallback: if WebGL is not available, or under reduced motion, render the same lanes, heartbeat and markers as an SVG at
  the same size (`web/src/night/NightSvg.tsx`), driven by the same data. The SVG is not a lesser design: same colours,
  same labels.

### 2. The crew: `web/src/crew/CrewLanes.tsx`

Seven rows, one per agent, in order: Intake, Flaky rerun, Diagnostician, Linux witness, Fixer (Tirion), Inspector,
Reporter. Each row: the agent's name and a one-line job ("runs the tests on Windows", "reruns the failures to throw out
luck", "groups failures by cause", "runs the same tests on Linux", "writes the fix in its own worktree", "reruns,
checks nothing was weakened, confirms on Linux", "opens the draft pull request"), then its `agentSpans` as bars on the
shared night time axis. A bar fills up to the playhead (`clip-path: inset(0 X% 0 0)`, not width). A Fixer bar with
`attempt > 1` carries a small "×2" chip. Rejected Inspector bars are Windows red, accepted ones Linux blue. Thin curved
connectors (SVG paths) join each `handoffs()` pair and draw (`stroke-dashoffset`) as the playhead passes the hand-off.
The agent whose span holds the playhead has its name in dawn. Clicking a row shows, under the lanes, that agent's
events so far as plain sentences from `describe`. (Pattern reference: "AI Agent Lanes" by kokonutui and "Agent Trace"
on 21st.dev: one playhead time drives every visual; bars fill, statuses flip queued, running, done; scrubbing back
un-runs it. Build it with our tokens; copy no colours from them.)

### 3. The patients: `web/src/patients/PatientChart.tsx`, one chart-paper sheet per patient

- Header: the repo name, "at 1df42ee" (mono), and three numbers that count up (GSAP, once, when first reached by the
  playhead): tests run, failed on Windows, failed on Linux. Then the proof in one sentence: "Linux passed all 31: they
  fail only on Windows." with the witness run id as a link to
  `https://github.com/egbujor-emmanuel/<fork>/actions/runs/<id>` when the fork is known from `pr.opened`, else plain.
- A `<table>` of clusters: cause (`PATH_SEPARATOR`, `DRIVE_LETTER`, `SHORT_PATH`, `OTHER` shown as "Path separator",
  "Drive letter", "Short path", "Other"), the evidence in mono with every backslash and drive letter painted Windows red
  and bold (`splitEvidence`), tests (count), Tirion (attempts, e.g. "2 tries"), Inspector (four small checks in a row:
  cluster tests, full suite, anti-cheat, Linux, each a filled Linux-blue dot when passed, a red ring when failed, empty
  when not yet run), and the outcome: "Draft PR #2" as a real link, "Needs a person" in Windows red, or "Working" with a
  dawn dot. A row expands (button, `aria-expanded`) to list its test names in mono.
- Rows appear and change only as the playhead reaches their events.

### 4. The morning, and the log

- At `night.end` (or the end of the replay), a sentence in 24px from `totals`: "5 fixes are waiting for review as draft
  pull requests. 1 cluster needs a person." followed by the PR links as a plain list ("json-schema #2, path separator,
  8 tests").
- The night log: the newest 14 `describe` lines up to the playhead, mono 13px, times on the left, `aria-live="polite"`.

### 5. The transport (sticky at the bottom of the viewport)

Play/pause (`lucide-react` icons, a real `<button>`), a scrub rail across the whole night with hour ticks (19:46, 20:46,
…), a dawn playhead knob, the clock "22:14 UTC, 2 h 28 min into the night", and speed buttons "60x", "240x", "600x"
(default 240x: six hours in 90 seconds). The rail is a keyboard slider (`role="slider"`, arrows, Home, End). In live mode
the transport shows "Following the night" and the playhead sits at the newest event; dragging back pauses following and
a "Back to now" button returns.

## Live and replay

`web/src/data/source.ts`: if `#winshift-events` exists, replay mode with those events (start paused at the start of the
night with the orchestrated moment, then play at 240x when the visitor presses "Replay the night"; also autoplay when the
URL has `?autoplay`). Otherwise live mode with `new EventSource('/events')`, appending each event and reducing.

## Security and accessibility (blocking)

- Event text comes from other people's repos. Render text only as React children (escaped). No
  `dangerouslySetInnerHTML` anywhere. Links only when the URL starts with `https://github.com/`; `rel="noreferrer"`.
- Real landmarks (`header`, `main`, `section` with headings), the tables are real tables, every control is a `<button>`
  or a link with a visible 2px dawn focus ring, the 3D canvas has `aria-hidden` and the same facts are in the DOM.
- Lighthouse-style floor: no layout shift after load, no console errors, works at 375px wide (stacked) and at 1920px.

## Open your own night (no upload)

On the static copy and in replay mode, an "Open a night" button (and drag-and-drop of a file anywhere on the page) takes
any `events.jsonl` (a WinShift run's `runs/<date>/events.jsonl`) and replays it in place of the embedded night. The file
is read in the browser with `File.text()`; nothing is sent anywhere. Parse it line by line in `src/view/timeline.js`
(`parseEventsText(text)`: skip blank lines, reject a line that is not a JSON object with `ts`, `seq` and `kind`, and
report how many lines were skipped); show "Opened <file name>: <n> events, night of <date>" or a plain error ("This
file has no WinShift events. Pick runs/<date>/events.jsonl from a WinShift work folder."). Test `parseEventsText` in
`test/view/timeline.test.ts` with the real night, a file with one bad line, and an empty file.

## Remove, update

- Delete the placeholder page and its `placeholder.test.ts` (034); `npm run build:view` now writes
  `src/view/dist/index.html`. Keep `test/view/server.test.ts` and `static.test.ts` passing against the built page.
- Add `test/view/dist.test.ts`: the built page exists, is under 2.5 MB, contains `winshift-events` handling and
  `EventSource('/events')`, contains no `http://` or `https://` in any `src=` or `href=` attribute, and no
  `dangerouslySetInnerHTML` appears anywhere under `web/src`.
- Regenerate `runs/night-2026-12-22/view.html` with `winshift view --static` and update ONLY its line in that folder's
  `EXPORT.md`.

## Rules

- Do not change any CLI behaviour, test or assertion outside `src/view`, `test/view`, `web/` and the README line below.
  Do not raise any timeout.
- `npx tsc --noEmit`, `npm --prefix web run build`, and `node --test "test/**/*.test.ts"` pass.
- Run the build, then open `src/view/dist/index.html` is not possible for you; instead check the built file's size and
  grep it for the contract strings, and keep components small (under 200 lines each).
- README: replace the screenshot placeholder line from 034 only if you created the image; otherwise leave it.
- Never print or commit a token. No runtime network calls.
- Commit once, message: `feat: the night board, a 3D live and replay view of the night`

## Test runs (important)

Run only the test files you add or change, one file at a time (`node --test test/view/<file>.test.ts`), and `npx tsc --noEmit`. Do NOT run the whole suite and do NOT run `test/night/*` or `test/durable/*`: they take minutes each and cut your session off. The full suite is run after your commit.
