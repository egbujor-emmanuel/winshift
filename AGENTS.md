# Instructions for coding agents working on WinShift

Read `PRD.md` first. It is the source of truth.

## Stack
- Node.js 24, TypeScript run directly by Node (type stripping). No build step, no `tsc` output committed. Use `import type` for type-only imports and only erasable TypeScript syntax (no enums, no namespaces, no parameter properties).
- Omega packages: `@future-agi/omega-core`, `@future-agi/omega-sdk`, `@future-agi/omega-memory`. **Never install anything from the `@omega` npm scope.** The Omega repository's examples import `@omega/core`; when you copy from them, import from `@future-agi/omega-core` instead.
- Omega reference (local clone): `../vendor/omega`, especially `examples/cookbook/39-crash-safe-workflow`, `41-nightly-scheduled-agent`, `45-triage-handoff-desk`, `46-planner-solver-verifier-team`, `52-supervise-cli-subagents`, and `docs/public-docs/components/runtime-and-context-options.md` (tool journal). Check an API there before you use it.
- Tests: `node --test`. Coverage: `c8` writing `coverage/lcov.info`.
- Exception: the `winshift view` front end lives in `web/` and is built with Vite into `src/view/dist/index.html`, which is committed; the CLI itself has no build step.

## Rules
- Small modules, one job each, under 300 lines. Functions under 50 lines.
- Every external command goes through `execFile` with an argument array. No `exec`, no shell strings, no `shell: true`. On Windows resolve `npm`, `npx`, `pnpm`, `yarn` to their `.cmd` shim explicitly.
- Paths: build them with `node:path`; compare them after normalising; never hard-code `/` or `\`.
- Validate every input from outside (env, CLI flags, git output, test reporter output, model output, JSON files) and fail with a clear message.
- Never log or commit secrets. Read `GEMINI_API_KEY`, `NVIDIA_API_KEY`, `SONAR_TOKEN` and `GITHUB_TOKEN` from the environment only.
- Every side effect (git push, workflow dispatch, PR create, Tirion run, SonarQube scan) is idempotent: check the world first, then act.
- Write a test with every module. Keep the SonarQube quality gate green: no new bugs, vulnerabilities or code smells you could have avoided, and coverage on new code at 80% or more.
- Conventional commits (`feat:`, `fix:`, `test:`, `docs:`, `chore:`). Commit after each working step.
