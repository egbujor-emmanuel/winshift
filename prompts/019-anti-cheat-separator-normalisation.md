Read AGENTS.md first, then lines 1–40 and 85–100 of `src/inspect/anti-cheat.ts`.

## What the real run showed

On hyperjump-io/json-schema, cluster PATH_SEPARATOR (8 tests) was rejected twice by `changed-assertion`. Tirion's fix was correct.

The library reports locations as URL-style paths, always `/`. The tests built their **expected** value with the native `join`/`relative`, which gives `\` on Windows. The fix normalises the expectation. Real lines from the diff:

```diff
-      const mainPath = relative(cwd(), fileURLToPath(main));
+      const mainPath = relative(cwd(), fileURLToPath(main)).replaceAll(sep, "/");
-        `${relative(cwd(), fileURLToPath(main))}#/properties/bar/type`
+        `${relative(cwd(), fileURLToPath(main)).replaceAll(sep, "/")}#/properties/bar/type`
-      expect(result.errors.map(...)).to.eql([`${join("moved", otherName)}#/type`]);
+      expect(result.errors.map(...)).to.eql([`${posix.join("moved", otherName)}#/type`]);
```

Rule 4 only allows an assertion change when the old line hard-coded `/` or `\` in a string literal. It misses this reverse case: an old line built with native path functions, a new line that normalises to `/`. `PLATFORM_AWARE` also misses a bare `posix.join(` with no `path.` prefix.

## Task 1: allow exactly a pure separator normalisation, nothing else

In `checkAssertions`, for `PATH_SEPARATOR` and `DRIVE_LETTER` clusters only, a removed/added assertion-line pair is allowed when the added line, after these rewrites, equals the removed line **exactly** (whitespace-insensitive):

1. Remove any of these, at any position:
   - `.replaceAll(sep, "/")` and `.replaceAll(path.sep, "/")`, with any quote style;
   - `.split(sep).join("/")` and `.split(path.sep).join("/")`;
   - `.replace(/\\/g, "/")` and `.replaceAll("\\", "/")`.
2. Replace `posix.join(` → `join(`, `path.posix.join(` → `path.join(`, and the same for `relative`, `resolve` and `normalize`.
3. Remove `pathToFileURL(…).href` wrapping only if the old line had `fileURLToPath` of the same argument. If this is hard, leave it out and say so.

Also accept the case where the normalisation sits on a line that is not an assertion (a helper or a `const` used by the assertion). That is already allowed today, because only assertion lines are checked; keep it so.

Pair the lines by order inside each hunk. Any assertion change that is not such a pair still fails with today's messages: a different literal, a removed `expect`, a changed matcher (`toEqual`→`toBeDefined`), a changed count. Add `posix.` to `PLATFORM_AWARE`.

Update the module's header comment to state the new rule precisely.

## Task 2: SonarQube S8786 in `src/diagnose/shape.ts:18`

Rewrite that regex so no part can match the same text in more than one way, keeping the behaviour. Add a 50,000-character near-miss test that must finish within 100 ms.

## Tests

- **Allowed:** each of the three real pairs above passes in a PATH_SEPARATOR cluster.
- **Still rejected:**
  - the same pair in a SHORT_PATH cluster;
  - `.replaceAll(sep, "/")` plus a changed literal on the same line;
  - `expect(x).to.eql(y)` → `expect(x).to.be.ok`;
  - `.replaceAll(sep, "/")` added and the `#/type` suffix removed;
  - a removed assertion line with no added pair.
- The existing anti-cheat tests pass unchanged.

## Check and commit

- Run only `node --test "test/inspect/**/*.test.ts" "test/diagnose/**/*.test.ts"` and `npm run typecheck`, each piped to `Select-Object -Last 15`.
- Commit with `feat: anti-cheat allows a pure separator normalisation of an expectation, nothing more`. Do not push.

Sessions here are cut off after about 4–5 minutes by a per-minute token limit. Read files by line range, make each tool call count, and commit as soon as the checks pass.
