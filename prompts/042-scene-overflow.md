# 042: the 3D scene's hidden labels widen the page on a phone

At 375x812 (Chromium, replaying `runs/night-2026-12-22`), `document.documentElement.scrollWidth` is 727 while
`document.body.scrollWidth` is 375, so the page can still be dragged sideways. The cause: the scene overlay's
positioned labels (`web/src/night/Projector.tsx` and what it renders: the hour labels `19:46` to `23:46` and the PR
markers like `PR #2`) are placed with `position: absolute` at projected x positions up to 878 px, and they still count
toward the document's scroll width even when they are `invisible`.

Fix both ends:

1. Clip the scene: the element that holds the canvas and its overlay gets `overflow: clip` (with `overflow: hidden`
   as the fallback) and `contain: paint`, so nothing inside it can widen the page.
2. Do not render (return null for) a label or marker whose projected x is outside `[0, width]` of the scene, instead
   of rendering it invisible.

Add to `test/view/dist.test.ts` only what can be checked without a browser (for example that the scene wrapper's class
list includes the clip). Rebuild, regenerate `runs/night-2026-12-22/view.html`
(`node bin/winshift.ts view --static runs/night-2026-12-22/view.html --run runs/night-2026-12-22`) and update ONLY the
`view.html` line in `runs/night-2026-12-22/EXPORT.md` to its new sha256.

## Rules

- Change only `web/src/night/**`, `test/view/dist.test.ts`, the rebuilt `src/view/dist/index.html` and the two files in
  `runs/night-2026-12-22` named above. Do not run npm install.
- `npx tsc --noEmit` and `npm --prefix web run build` pass. Run only `node --test test/view/dist.test.ts` and
  `node --test test/export/view.test.ts`. Do NOT run the whole suite.
- Never print or commit a token.
- Commit once, message: `fix: the night scene never widens the page`
