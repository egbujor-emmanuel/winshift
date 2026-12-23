# 038: the board's first look

I reviewed the built board in Chromium at 1920x1080, 375x812 and with reduced motion, replaying
`runs/night-2026-12-22`. After a seek to the end it is right: the heartbeat runs along the floor in 3D, the crew lanes
show the hand-offs, the patient charts carry the real numbers and draft PR links, and the morning and the log are full.
The first look, which is what a judge sees, is wrong in three ways. Fix only these.

## 1. A finished night opens on the morning

`web/src/data/playback.ts` starts the playhead at `bounds.start`. A replay therefore opens at 19:46, "0 s into the
night": every agent reads Queued, the patients section says nothing has been admitted, and the log has one line.

- In replay mode the playhead starts at `bounds.end`, so the page opens on the finished night.
- "Replay the night" and `?autoplay` play from `bounds.start`, as now.
- When the bounds change (a visitor opens their own night with "Open a night"), the playhead moves to the new night's
  end. Live mode is unchanged: it follows the newest event.
- Test it in plain JS: if the start-time choice is not already a pure function in `src/view/timeline.js`, add one
  (`initialPlayhead(mode, bounds, autoplay)`) and test it in `test/view/timeline.test.ts`.

## 2. The camera is framed from the first frame

At first load the scene shows a thin, distant sliver of floor in the middle of the 520 px panel, the hour labels
piled on top of each other at the far end, no visible heartbeat, and empty space everywhere else. After any seek the
framing is right. `web/src/night/CameraRig.tsx` places the camera only inside a tween's `onUpdate`, so until a tween
runs the camera is wherever three.js put it.

- Place the camera synchronously on mount and on every resize (the same `place()` maths, no tween), then tween only
  on later playhead changes. Under reduced motion there is never a tween.
- The first-load intro (`web/src/night/intro.ts`) still runs once, from that framed position.

## 3. Hour labels never overlap

The floor's hour labels pile up where the floor recedes (`22:46`, `23:46`, `00:46`, `01:46` drawn over each other).
Draw a label only if its projected screen position is at least 64 px from the last label drawn, walking from the
playhead outward. The nearest labels always show.

## Rules

- Change only `web/src/**`, `src/view/timeline.js` (if you add the function) and `test/view/timeline.test.ts`.
  Do not change any other test, CLI behaviour or dependency (do not run npm install; packages are installed).
- `npx tsc --noEmit` and `npm --prefix web run build` pass, then regenerate `runs/night-2026-12-22/view.html` with
  `node bin/winshift.ts view --static runs/night-2026-12-22/view.html --run runs/night-2026-12-22` and update ONLY
  the `view.html` line in `runs/night-2026-12-22/EXPORT.md` to its new sha256, as before.
- Run only `node --test test/view/timeline.test.ts`, `node --test test/view/dist.test.ts` and
  `node --test test/export/view.test.ts`, one at a time. Do NOT run the whole suite, `test/night/*` or
  `test/durable/*`.
- Never print or commit a token.
- Commit once, message: `fix: the board opens on the finished night, framed`
