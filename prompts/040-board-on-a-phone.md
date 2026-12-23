# 040: the board on a phone (375 px)

The board is right at 1440 and 1920 px. At 375x812 (checked in Chromium, replaying `runs/night-2026-12-22`) the page is
887 px wide instead of 375, so it scrolls sideways. Three causes, all under `web/src`:

1. **The patient tables** (`web/src/patients/PatientChart.tsx`, `ClusterRow.tsx`) are wider than the screen. Under
   900 px, put each table in its own horizontally scrollable container (`overflow-x: auto`, a visible focus ring on
   the container, `tabIndex={0}`, `role="region"` with an `aria-label` naming the patient), so the page itself never
   scrolls sideways. Keep the evidence column in Cascadia Mono; let it wrap at `\`, `/` and spaces rather than
   overflow.
2. **The crew lanes** (`web/src/crew/*`): under 900 px the lane bars are drawn on top of the agent's name and
   description. Under 900 px, put the name and description on their own line above the lane track, and give the track
   the full width.
3. **The transport** (`web/src/transport/*`): under 600 px the rail is a few pixels wide and the hour labels overlap.
   Under 600 px, lay it out in two rows: Play, the time text and the speed buttons on the first row; the rail on its
   own full-width row below, with at most four hour labels (first, last and two evenly spaced). The page keeps
   enough bottom padding that the sticky transport never covers the last line of the night log.

Also: `web/package.json` now pins `three` to 0.182.0 (installed before your session) so @react-three/fiber's
`THREE.Clock` no longer prints a deprecation warning. Do not change it.

## Check

- After building, write a small Node script under `test/view/` ONLY if it needs no browser; otherwise do not add a
  test for layout. Do add to `test/view/dist.test.ts`: the built page contains no `THREE.Clock` deprecation text
  ("This module has been deprecated") from three.
- `npx tsc --noEmit` and `npm --prefix web run build` pass; then regenerate `runs/night-2026-12-22/view.html` with
  `node bin/winshift.ts view --static runs/night-2026-12-22/view.html --run runs/night-2026-12-22` and update ONLY
  the `view.html` line in `runs/night-2026-12-22/EXPORT.md` to its new sha256, as before.
- Run only `node --test test/view/dist.test.ts` and `node --test test/export/view.test.ts`. Do NOT run the whole
  suite, `test/night/*` or `test/durable/*`.

## Rules

- Change only `web/src/**`, `test/view/dist.test.ts`, the rebuilt `src/view/dist/index.html`, and the two files in
  `runs/night-2026-12-22` named above. Do not run npm install.
- Keep the design system (`web/DESIGN_SYSTEM.md`): palette, type scale, radii, motion rules.
- Never print or commit a token.
- Commit once, message: `fix: the board fits a phone`
