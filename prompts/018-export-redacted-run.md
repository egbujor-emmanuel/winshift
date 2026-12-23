Read AGENTS.md first.

## Why

WinShift's own writers already redact the profile path through `src/util/redact.ts`. But a night's folder `runs/<date>/` also holds the patient runner's **raw** output, and it must stay raw because the classifier reads the real 8.3 short name to detect SHORT_PATH failures. Those files are:

- `intake/stdout.txt`, `intake/reporter.json`, `intake/vitest-evidence.json`;
- the same files under `flaky/rerun-N/` and under the Inspector's reruns.

In a real run each of these contains the profile name. The run folder is what we publish as the proof of the 6-hour run, so it needs a redacted export.

## Task

Add `winshift export --date YYYY-MM-DD --out <dir>`:

1. **Copy.** Copy `runs/<date>/` to `<dir>` with the same tree. Refuse if `<dir>` exists and is not empty, or if it is inside `runs/`.
2. **Redact.** Text files (`.json`, `.jsonl`, `.txt`, `.log`, `.md`, `.html`, `.xml`, `.tap`, or anything without NUL bytes in its first 8 KiB) go through the existing `redact.ts` redactor. Binary files are copied unchanged, and a binary file that contains a profile form in its bytes fails the export. Stream large files line by line so a 64 MiB stdout does not load whole.
3. **Verify.** After copying, scan every file in `<dir>` for every profile form the redactor knows: long, 8.3 short, URL-encoded, doubled-backslash, and the bare folder name. Any hit fails the export with the file and line number; the hit's text is printed only as its redacted form.
4. **Manifest.** Write `<dir>/EXPORT.md`:
   - that the folder is a redacted copy of `runs/<date>/`;
   - exactly what was replaced (`<HOME>`, `<TMP>`) and that nothing else changed;
   - the file count;
   - a SHA-256 of every original file and of every exported file, so anyone holding the originals can check that only the redaction differs.
5. **Wire it up.** Add the command to `src/cli/main.ts` and to its usage text.

## Tests

- A fake run dir with a long-name path, a short-name path, a URL-encoded short name and a doubled-backslash JSON path, in a `.json`, a `.txt` and a `.jsonl`: all are redacted, and the verify scan passes.
- A file the redactor cannot clean, simulated with an injected redactor that does nothing: the export fails and names the file.
- Refuses a non-empty `<dir>` and a `<dir>` inside `runs/`.
- `EXPORT.md` lists matching file counts and hashes.

## Check and commit

- Run only `node --test "test/cli/**/*.test.ts" "test/util/**/*.test.ts"` and `npm run typecheck`, each piped to `Select-Object -Last 15`.
- Commit with `feat: export a redacted copy of a night's run folder for publishing`. Do not push.

Sessions here are cut off after about 4–5 minutes by a per-minute token limit. Read files by line range, make each tool call count, and commit as soon as the checks pass.
