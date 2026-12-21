Read AGENTS.md first, then the Witness row of the crew table in PRD.md, `src/intake/run.ts`, `src/intake/types.ts` and `src/durable/journal.ts`.

Build the Witness. It proves that a failure seen on Windows passes on Linux, using GitHub Actions on **our fork** of the patient project. Only failures that fail on Windows and pass on Linux are Windows-only; everything else is reported and left alone.

## How it works

1. **Fork.** `ensureFork(upstream)`:
   - Find or create our fork of `owner/repo` through the GitHub REST API (`GET /repos/{me}/{repo}`, else `POST /repos/{owner}/{repo}/forks`), and wait until it answers.
   - Enable Actions on it with `PUT /repos/{me}/{repo}/actions/permissions` `{ "enabled": true, "allowed_actions": "all" }`, because forks start with Actions off.
   - Idempotent: check first, then act.
2. **Witness branch.** `pushWitnessBranch(fork, sha)`:
   - In a local clone of the patient, create branch `winshift/witness/<sha7>` at the patient commit.
   - Add one commit that only writes `.github/workflows/winshift-witness.yml`, and push it to the fork with `git` through `execFile`.
   - The push event triggers the run. `workflow_dispatch` is not usable, because it needs the workflow on the default branch.
   - If the branch already exists on the fork with that workflow at that commit, push nothing.
3. **Workflow template** in `src/witness/workflow.ts`, rendered from data with no string concatenation of user input. It runs on `ubuntu-latest` and:
   - checks out the patient;
   - checks out `egbujor-emmanuel/winshift` at a pinned commit into `.winshift/`;
   - sets up Node 24;
   - installs the patient's dependencies from its lockfile (`npm ci`, `pnpm install --frozen-lockfile` or `yarn install --frozen-lockfile`, based on detection);
   - runs `node .winshift/bin/winshift.ts witness-run --project . --out witness.json`, which runs `runIntake` and writes its result;
   - uploads `witness.json` with `actions/upload-artifact`.

   Pin every action to a full commit SHA:
   - copy the SHAs already in `.github/workflows/ci.yml` for checkout and setup-node;
   - for upload-artifact use `actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9 # v7.0.2`, which I resolved from the tag.

   Set `permissions: contents: read`.
4. **Wait and fetch.** `awaitWitnessRun(fork, branch, headSha)`:
   - Poll `GET /repos/{fork}/actions/runs?branch=<branch>&head_sha=<sha>` with backoff and a deadline, until the run completes.
   - Then `GET .../runs/{id}/artifacts` and download the zip from `GET .../artifacts/{id}/zip`, which redirects; follow it without sending the token to the other host.
5. **Zip.** `src/witness/zip.ts`: a minimal reader for one named entry. Parse the end-of-central-directory record and the central directory, then inflate the entry with `node:zlib` `inflateRawSync` (method 8) or copy it (method 0). Bound the sizes, reject zip64, encryption and path traversal, and validate the CRC-32. No new dependency.
6. **Compare.** `src/witness/compare.ts`: given the Windows intake result and the Linux one, label every Windows failure:
   - `windows-only`: passes on Linux;
   - `fails-everywhere`: fails on Linux too;
   - `not-run-on-linux`: missing from the Linux run;
   - Linux-only failures are listed separately.

   Match tests by `file` and full title. `file` is already relative with forward slashes.
7. **CLI.** Add `witness-run --project <dir> --out <file>` to `src/cli/main.ts`. It runs `runIntake` and writes the result as JSON; it never throws, and a failed intake is a result.

## GitHub client

- `src/witness/github.ts` uses `fetch` only.
- The token comes from `GITHUB_TOKEN`. Never log it.
- Send `Accept: application/vnd.github+json` and `X-GitHub-Api-Version: 2022-11-28`.
- Handle 403/429 rate limits by reading `retry-after` or `x-ratelimit-reset`. Make every call a typed result.
- Record each side effect (fork, actions enable, push) through the tool journal in `src/durable/journal.ts`, with the idempotency key `winshift:witness:<upstream>:<sha>`.

## Tests

No network in tests.
- Run a local `node:http` server that plays the GitHub API: fork exists or not, Actions disabled, runs pending then completed, an artifact redirect to a second host.
- Assert the token is never sent to the redirect host.
- Zip reader: tests on zips built in the test with `node:zlib` `deflateRawSync`, plus a stored entry, a bad CRC, a traversal name and a truncated file.
- Compare: tests built from the real `test/fixtures/reporters/vitest-evidence-json-schema.json` parsed through the existing parser, against a hand-built Linux result.
- Workflow: a snapshot-style test that the rendered YAML pins every `uses:` to 40 hex characters.

## Rules for this session

- Run only `node --test "test/witness/**/*.test.ts" "test/intake/**/*.test.ts" "test/cli/**/*.test.ts"` and `npm run typecheck`. Do not run the full `npm test` or `npm run coverage`. Do not call the real GitHub API.
- No new dependencies.
- Commit with `feat: Witness proves Windows failures pass on Linux through GitHub Actions on our fork`. Do not push.
