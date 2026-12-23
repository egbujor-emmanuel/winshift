# 037: finish 035 (the board is now built; update the 034 tests and the published replay)

Your 035 session wrote the board's source (commits 5360a33 and 3e8c4bd) but could not install packages. They are
installed now: `web/node_modules` exists, and `web/package.json` and `web/package-lock.json` list the dependencies
(Vite 7, `@vitejs/plugin-react` 5, React 19, three, @react-three/fiber 9, GSAP, Lenis, Tailwind 4, TypeScript 5).
`npm run build:view` succeeds and writes `src/view/dist/index.html` (about 1.4 MB). Do not reinstall or change versions.

What is left is the "Remove, update" part of `prompts/035-the-night-board.md`. The suite has six failing tests now:

1. `test/view/placeholder.test.ts` (five failures) tests the 034 placeholder page, which the built board replaces.
   Delete it, as 035 says. Its security checks must survive in `test/view/dist.test.ts`: the built page has no
   `http://` or `https://` in any `src=` or `href=` attribute; no `dangerouslySetInnerHTML` anywhere under `web/src`;
   `winshift-events` handling and `EventSource('/events')` are in the built page. Add any that `dist.test.ts` lacks.
   Also add: no file under `web/src` assigns `innerHTML`, and every external link in `web/src` is built only from a
   URL that starts with `https://github.com/` (test the helper in `web/src/lib/links.ts` through its source, or move
   the check into plain JS under `src/view/` and test it there).
2. `test/export/view.test.ts` "export writes view.html from the redacted events": the assertion
   `view.includes('<HOME>')` passed only because the placeholder page happened to contain that text. The embed step
   escapes `<` as `\u003c` inside the JSON block (correct, it keeps `</script>` out). Assert on the embedded block
   instead: parse the `winshift-events` JSON out of the page and check that an event's text contains `<HOME>` and that
   `Some Body` appears nowhere in the file. Do not loosen anything else in that test.
3. Regenerate `runs/night-2026-12-22/view.html` with
   `node bin/winshift.ts view --static runs/night-2026-12-22/view.html --run runs/night-2026-12-22` and update ONLY
   the `view.html` line in `runs/night-2026-12-22/EXPORT.md` to the new sha256 (both hash columns, the way 034 wrote
   it). Touch nothing else in that folder.
4. Commit `web/package.json`, `web/package-lock.json` and the rebuilt `src/view/dist/index.html`.

## Rules

- `npx tsc --noEmit` and `npm --prefix web run build` pass. Run the changed test files one at a time:
  `node --test test/view/dist.test.ts`, `node --test test/view/static.test.ts`, `node --test test/view/server.test.ts`,
  `node --test test/export/view.test.ts`. Do NOT run the whole suite and do NOT run `test/night/*` or
  `test/durable/*`: they take minutes each and cut your session off. The full suite is run after your commit.
- Do not change any CLI behaviour, `src/view/*.js` logic, or any other test. Do not raise any timeout.
- Never print or commit a token. Never commit `web/node_modules`.
- Commit once, message: `feat: the night board, a 3D live and replay view of the night`
