# 029: files a test run leaves behind stay out of the fix commit

On the real night of 2026-12-22, the draft PR for sindresorhus/trash-cli (egbujor-emmanuel/trash-cli#1, cluster `c-e8a59203d3ee`) committed three files that the patient's own test suite creates and never removes: `_fixture_dot/.hidden`, `_fixture_nodot/.hidden` and `_fixture_nodot/visible`. After the baseline Intake run, the same paths show up as untracked in the patient clone `.winshift/patients/trash-cli` (`git status --porcelain` prints `?? _fixture_dot/` and `?? _fixture_nodot/`). `commitWorktree` in `src/fix/worktree.ts` runs `git add -A`, so whatever the tests left in the worktree went into the fix, and the anti-cheat counted it ("4 files changed"). The `cli.js` change itself is the real fix and stays.

## Do

1. **Exclude byproducts after the baseline run.** Wherever the patient's baseline Intake runs in the patient clone (the first pass, the watch-round recovery and the upstream pass all use it; find the shared step in `src/night/patient-steps.ts` / `upstream-pass.ts`), list the untracked files afterwards with `git ls-files --others --exclude-standard -z` in the clone. Add each one to the clone's `info/exclude` as an anchored, literal entry: put a leading `/` on it and escape `\`, `*`, `?`, `[`, a leading `#` and a leading `!` as gitignore requires. Reuse or extend `ensureExcluded` / `excludeFile` from `src/night/worktree-deps.ts`. Export them, or move them to a small shared module. The entries must not repeat: running it twice adds nothing. `info/exclude` is shared by every worktree of the clone, so `git add -A` in a fix worktree then skips these paths. Log `intake.byproducts_excluded` with `{ repo, count }` when `count > 0`. Files we put in the clone ourselves (the `node_modules` junction entries) are not byproducts and must not be listed twice.
2. **Remove byproducts from a fix branch that already has them.** Add a watch-round step, run after the PR recheck in the same round, for every accepted cluster with an open draft PR (the records the recheck already reads):
   - In the cluster's worktree, list the files the fix branch changes against its base commit (`git diff --name-only <base>...HEAD`) and intersect them with the excluded byproduct paths.
   - If any are present, run `git rm -r --cached --quiet -- <paths>` and commit with `chore: keep test byproducts out of the fix` (the same identity and `commit.gpgsign=false` as `commitWorktree`). Then push with the existing `pushStep` (`--force-with-lease`) only after `assertOwnFork`, as `pr-recheck.ts` does.
   - Journal it as `tidy-<cluster>-<headSha>` in the cluster's store, so a resumed night never repeats it, and log `pr.tidied` with `{ repo, clusterId, number, removed }`.
   - Then post one PR comment saying which byproduct files were removed and that the fix is otherwise unchanged. Use the hidden-marker idempotency and the `assertOwnFork` check of `src/night/fixed-comment.ts`.
   - A branch with no byproducts is left alone and nothing is logged.
3. The rule stays: draft PRs on our fork only, and nothing is ever pushed or posted upstream.

## Tests (node:test, temp git repos or stub runners, no network)

- After a baseline run that leaves `_fixture_dot/.hidden` and `a b/[x].txt` untracked, `info/exclude` gains `/_fixture_dot/.hidden` and a correctly escaped entry for the second path. `git status --porcelain` in a worktree of that clone no longer lists them. A second run adds no duplicate lines.
- `commitWorktree` in a worktree where a byproduct and a real fix file both exist commits only the fix file.
- The tidy step: on a branch whose fix commit includes a byproduct, it makes one `chore:` commit without the byproduct, calls the push stub once after `assertOwnFork`, posts one comment, and logs `pr.tidied`. Run again with the same head, it does nothing. On a branch without byproducts, it neither pushes nor comments. When `assertOwnFork` throws, it does not push.

## Rules

- A real night is running from this tree. Do not run `winshift night`, `winshift resume` or anything else that touches `.winshift/` or `runs/`.
- Do not run the full `npm test`. Run only the test files you touch or add, one glob at a time. The full suite is run for you afterwards.
- Run `npm run typecheck`.
- Commit with exactly this message: `fix: files a test run leaves behind stay out of the fix`. No Co-Authored-By trailer.
