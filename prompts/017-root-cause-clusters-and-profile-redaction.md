Read AGENTS.md first, then `src/diagnose/cluster.ts` (94 lines).

## What the real run showed

The pre-flight night on hyperjump-io/json-schema (30 deterministic Windows-only failures, all confirmed by the Linux Witness) produced **14 clusters**. There are only about four root causes. The clusters:

```
PATH_SEPARATOR  .reference-without-target-test-bJNPsA\\missing.schema.json      (1)
PATH_SEPARATOR  .reference-without-target-test-bJNPsA\\a.schema.json#/$defs/bar (1)
PATH_SEPARATOR  .reference-without-target-test-bJNPsA\\a.schema.json            (1)
PATH_SEPARATOR  .validate-test-3FC75c\\person.schema.json#/properties/age/minimum (1)
PATH_SEPARATOR  ..\\..\\..\\..\\..\\..\\..\\..\\folder\\root.json                (1)
PATH_SEPARATOR  ./src\bundle\file-schemas\string.schema.json                     (1)
PATH_SEPARATOR  ./src\bundle\file-schemas\main.schema.json                       (1)
PATH_SEPARATOR  moved\\110.schema.json#/type                                     (1)
SHORT_PATH      <8.3 short name of the profile folder>                            (2)
SHORT_PATH      <the same short name, URL-encoded: ~ as %7E>                      (5)
DRIVE_LETTER    C:/                                                               (9)
DRIVE_LETTER    File URL path must be absolute                                    (1)
OTHER           AssertionError: expected undefined to match object { status: 'not-a-schema', …(1) } (1)
OTHER           AssertionError: expected undefined to equal 'missing'             (2)
```

Each cluster becomes its own Tirion Fixer session and its own branch, so the same bug would be fixed up to 8 times, in parallel branches that conflict. The cause: the cluster key is the class plus the literal evidence token, and that token carries:

- random temp-dir suffixes (`-bJNPsA`, `-3FC75c`);
- file names;
- URL encoding;
- the user's profile name.

## Task 1: cluster by root cause, not by token

Change the key to the class plus a normalised **evidence shape**:

1. URL-decode the evidence (`%7E` → `~`, `%20` → space; ignore malformed escapes).
2. Replace the user's profile directory, in long form, 8.3 short form and URL-encoded form, with `<HOME>`. Get these from `os.homedir()` and from `realpathSync.native` of the 8.3 form when one exists. Also replace `os.tmpdir()` with `<TMP>`.
3. Replace temp-dir names that end in a random suffix (`<prefix>-XXXXXX` with 6 or more mixed-case alphanumerics, as made by `mkdtemp`) with `<prefix>-*`.
4. For `PATH_SEPARATOR`, keep only the separator signature: the kind of path (relative `./`, parent `../`, bare, absolute) and the fact that it holds `\` where `/` was expected. Drop the file names and `#/json-pointer` fragments. For `DRIVE_LETTER`, a drive-letter path and the "File URL path must be absolute" error are the same root cause: merge them.
5. `OTHER` failures attach as `knock-on` to a classified cluster when they share a test file (as now). Otherwise they also attach when the classified cluster has a failure in the same top-level `describe` block, or when the same Witness run proves both windows-only and there is exactly one classified cluster in that test file's directory. Only when nothing matches do they form an `OTHER` cluster, and `OTHER` clusters go to the Fixer **after** all classified clusters.
6. Cap a cluster at 15 tests. A bigger one is split by test file, in sorted order, so one Tirion session stays small.

Ids stay deterministic: the hash of the class and the normalised shape. Write the rules in the module's header comment.

## Task 2: no profile name in anything we write

`events.jsonl`, `night.log`, `report.json/md/html` and PR bodies will be published as the run's proof. They must not contain the user's profile name in any form.

Add one redaction function (for example `src/util/redact.ts`) that replaces `<HOME>` and `<TMP>` as in Task 1, step 2. Apply it at the single point where events and logs are written, so every writer goes through it. Apply it also to report and PR-body text.

The redaction is part of the product and is documented in the README later. It is deterministic and never changes counts, ids or outcomes.

## Tests

- **The real fixture:** feed the anonymised json-schema Vitest fixture in `test/fixtures/reporters/` (its profile is `User Name` / `USERNA~1`) through Intake classification and `clusterFailures`, with a fake home of `C:\Users\User Name`. Assert:
  - at most 5 clusters;
  - no cluster id or evidence contains `bJNPsA`, `3FC75c`, `USERNA~1`, `USERNA%7E1` or `User Name`;
  - the ids are the same on a second run.
- **Unit tests** for each normalisation rule, the 15-test split, and the redaction (long, short and URL-encoded profile; tmpdir).
- **The event writer:** an event holding the home path is written redacted.

## Check and commit

- Run only `node --test "test/diagnose/**/*.test.ts" "test/night/**/*.test.ts" "test/report/**/*.test.ts"` and `npm run typecheck`, each piped to `Select-Object -Last 15`.
- Commit with `feat: cluster by root cause and redact the profile path from everything WinShift writes`. Do not push.

Sessions here are cut off after about 4–5 minutes by a per-minute token limit. Read files by line range, make each tool call count, and commit as soon as the checks pass.
