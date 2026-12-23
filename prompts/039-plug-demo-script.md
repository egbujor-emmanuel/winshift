# 039: the pull-the-plug demo as a committed script anyone can run

## Why

The video shows the pull-the-plug test on a small demo world, and the judges of the top finalists run that test
themselves. Everything the video shows must be in the repo and runnable with one command. Right now the demo world
lives in `runs/demo/pull-the-plug.ts`, which is excluded from git (`.git/info/exclude`) and prints lines that look like
a shell prompt (`$ winshift night`) although the script, not a person, starts the processes. Make it a real,
committed, honest script.

## Build

Create `scripts/pull-the-plug.ts` from `runs/demo/pull-the-plug.ts` (read it; it works). Keep its mechanics: a tiny
local patient repo, a local bare "fork", the fake GitHub server and the fake Tirion from the tests, a real
`night` child process (`test/fixtures/night-child.ts`) killed with SIGKILL while Tirion works, then a real `resume`
child process, then the counts. Changes:

1. Narration lines say what the script does, in plain words, never as a fake prompt. For example
   `Starting a night on one tiny patient (local fake GitHub, fake Tirion).`,
   `Tirion is fixing the cluster. Pulling the plug: SIGKILL pid 1234.`,
   `The night process is dead. Restarting it with resume.`
2. At start, print the run folder and the command that watches it:
   `Watch it: winshift view --run <runDir>` (the folder is created before the night starts so the view can follow it).
   Print paths through `redactProfile` from `src/util/redact.ts`.
3. Pacing flags, so a person watching can see each moment:
   `--hold-before-kill <seconds>` (default 0): wait this long after Tirion starts before the kill;
   `--hold-before-resume <seconds>` (default 1.5): wait this long between the kill and `resume`.
   Validate both (a number from 0 to 60), with a clear error otherwise.
4. The world goes under `os.tmpdir()/winshift-plug-<timestamp>` by default, or `--root <dir>` when given. Leave it
   in place at the end and print where it is (redacted), so the run's `events.jsonl` and report can be inspected.
5. End with the same counts line, and exit 0 only when the resumed night made exactly one draft PR, one witness push
   per commit and two Tirion sessions (the killed one and the redo); otherwise print what differs and exit 1.
6. `package.json`: add `"demo:plug": "node scripts/pull-the-plug.ts"`.
7. README, in "The pull-the-plug test" section: add a short paragraph after the test command: to watch it happen,
   run `npm run demo:plug -- --hold-before-kill 5 --hold-before-resume 4` and, in a second terminal, the
   `winshift view --run ...` command it prints.
8. `sonar-project.properties`: keep `scripts/` out of `sonar.sources` if it is not already (it is a demo, like the
   tests), but it must pass `npx tsc --noEmit`, so include it in `tsconfig.json`'s `include`.
9. Do not delete `runs/demo/pull-the-plug.ts`.

## Tests

`test/scripts/pull-the-plug.test.ts`: run the script once with `--root` set to a temp folder and both holds at 0;
assert exit code 0, the counts line, and that the printed text contains `SIGKILL`, `resume` and no profile path.
This test starts real processes; it may take up to a minute. Run it, and only it, with
`node --test test/scripts/pull-the-plug.test.ts`.

## Rules

- `npx tsc --noEmit` passes. Do NOT run the whole suite, `test/night/*` or `test/durable/*`.
- No new dependencies. Do not change `src/`, `web/` or any existing test.
- Never print or commit a token.
- Commit once, message: `feat: npm run demo:plug, the pull-the-plug test you can watch`
