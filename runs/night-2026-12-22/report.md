# WinShift morning report 2026-12-22

2 patients, 249 events, Tirion cost $3.1396.

## Summary

### Fixed, proven on both platforms

- hyperjump-io/json-schema `c-a3d8751ae444` PATH_SEPARATOR: accepted after 2 round(s) - https://github.com/egbujor-emmanuel/json-schema/pull/2
- hyperjump-io/json-schema `c-7d393fa7fe6e` OTHER: accepted after 2 round(s) - https://github.com/egbujor-emmanuel/json-schema/pull/3
- hyperjump-io/json-schema `c-98caf2ce4673` OTHER: accepted after 1 round(s) - https://github.com/egbujor-emmanuel/json-schema/pull/5
- hyperjump-io/json-schema `c-d8ebed0365c7` OTHER: accepted after 2 round(s) - https://github.com/egbujor-emmanuel/json-schema/pull/4
- hyperjump-io/json-schema `c-1b0c18325fa1` SHORT_PATH: accepted after 1 round(s) - https://github.com/egbujor-emmanuel/json-schema/pull/1
- sindresorhus/trash-cli `c-e8a59203d3ee` OTHER: accepted after 1 round(s) - https://github.com/egbujor-emmanuel/trash-cli/pull/1

### Needs you

- hyperjump-io/json-schema `c-fc606f283872` DRIVE_LETTER: Tirion did not change anything in answer to the findings

### Deferred: rate-limited, retry next night

Nothing was deferred.

### Other results

None.

## hyperjump-io/json-schema

- Commit: `1df42ee110a3bb449f2b49d8ec962eb28028f7c5`
- Windows run: completed: total 13616, passed 13561, failed 31, skipped 24
- Flaky tests: 0 (0)
- Linux witness: run 51154736873 success, windows-only 31, fails everywhere 0

### Clusters

- `c-a3d8751ae444` **PATH_SEPARATOR** - accepted: accepted after 2 round(s)
  - evidence: `./src\bundle\file-schemas\string.schema.json`
  - tests: 8
  - Tirion cost: $0.6308, session `sess_85d0c97304fdc3ae`
  - SonarQube gate: skipped - no SonarQube project configured
  - draft PR: https://github.com/egbujor-emmanuel/json-schema/pull/2
- `c-fc606f283872` **DRIVE_LETTER** - needs-human: Tirion did not change anything in answer to the findings
  - evidence: `File URL path must be absolute`
  - tests: 10
  - Tirion cost: $0.6443, session `sess_f49ba378b2e3b650`
  - SonarQube gate: skipped - no SonarQube project configured
- `c-7d393fa7fe6e` **OTHER** - accepted: accepted after 2 round(s)
  - evidence: `AssertionError: expected undefined to match object { status: 'not-a-schema', …(1) }`
  - tests: 1
  - Tirion cost: $0.6515, session `sess_34a3210961157728`
  - SonarQube gate: skipped - no SonarQube project configured
  - draft PR: https://github.com/egbujor-emmanuel/json-schema/pull/3
- `c-98caf2ce4673` **OTHER** - accepted: accepted after 1 round(s)
  - evidence: `TestTimeoutError: Test timed out in 5000ms.`
  - tests: 1
  - Tirion cost: $0.1160, session `sess_5fa624872a17746a`
  - SonarQube gate: skipped - no SonarQube project configured
  - draft PR: https://github.com/egbujor-emmanuel/json-schema/pull/5
- `c-d8ebed0365c7` **OTHER** - accepted: accepted after 2 round(s)
  - evidence: `AssertionError: expected undefined to equal 'missing'`
  - tests: 2
  - Tirion cost: $0.4699, session `sess_d04e07c01e91b02a`
  - SonarQube gate: skipped - no SonarQube project configured
  - draft PR: https://github.com/egbujor-emmanuel/json-schema/pull/4
- `c-1b0c18325fa1` **SHORT_PATH** - accepted: accepted after 1 round(s)
  - evidence: `<HOME>`
  - tests: 7
  - Tirion cost: $0.5149, session `sess_83be695ea82f31ab`
  - SonarQube gate: skipped - no SonarQube project configured
  - draft PR: https://github.com/egbujor-emmanuel/json-schema/pull/1

## sindresorhus/trash-cli

- Commit: `aa34e93727b2cc1fec5aa37761fd37f5aea11544`
- Windows run: completed: total 5, passed 0, failed 5, skipped 0
- Flaky tests: 0 (0)
- Linux witness: run 51165993824 success, windows-only 5, fails everywhere 0

### Clusters

- `c-e8a59203d3ee` **OTHER** - accepted: accepted after 1 round(s)
  - evidence: `AssertionError: t.false()`
  - tests: 5
  - Tirion cost: $0.1122, session `sess_8309923bb2b129a4`
  - SonarQube gate: skipped - no SonarQube project configured
  - draft PR: https://github.com/egbujor-emmanuel/trash-cli/pull/1

## Watch

- round 1 at 2026-12-22T20:52:24.404Z: retried 1 (accepted 1), new failures 0, fixed upstream 0, unchanged 0, PRs rechecked 0
- round 2 at 2026-12-22T21:22:24.421Z: retried 0 (accepted 0), new failures 0, fixed upstream 0, unchanged 0, PRs rechecked 0
- round 3 at 2026-12-22T21:52:24.426Z: retried 0 (accepted 0), new failures 0, fixed upstream 0, unchanged 0, PRs rechecked 0
- round 4 at 2026-12-22T22:22:24.437Z: retried 0 (accepted 0), new failures 0, fixed upstream 0, unchanged 0, PRs rechecked 0
- round 5 at 2026-12-22T22:52:24.444Z: retried 0 (accepted 0), new failures 0, fixed upstream 0, unchanged 0, PRs rechecked 0
- round 6 at 2026-12-22T23:22:24.460Z: retried 0 (accepted 0), new failures 0, fixed upstream 0, unchanged 0, PRs rechecked 0
- round 7 at 2026-12-22T23:52:24.471Z: retried 0 (accepted 0), new failures 0, fixed upstream 0, unchanged 0, PRs rechecked 0
- round 8 at 2026-12-23T00:22:24.489Z: retried 0 (accepted 0), new failures 0, fixed upstream 0, unchanged 0, PRs rechecked 0
- round 9 at 2026-12-23T00:52:24.503Z: retried 0 (accepted 0), new failures 0, fixed upstream 0, unchanged 0, PRs rechecked 0
- round 10 at 2026-12-23T01:22:24.513Z: retried 0 (accepted 0), new failures 0, fixed upstream 0, unchanged 0, PRs rechecked 0

## Timeline

- 2026-12-22T19:46:28.861Z night.start date=2026-12-22 hours=6 stopAt=2026-12-23T01:46:28.828Z patients=[hyperjump-io/json-schema,sindresorhus/trash-cli]
- 2026-12-22T19:46:29.065Z patient.start repo=hyperjump-io/json-schema resumed=false
- 2026-12-22T20:44:44.601Z pr.opened repo=hyperjump-io/json-schema clusterId=c-a3d8751ae444 url=https://github.com/egbujor-emmanuel/json-schema/pull/2 number=2 fork=egbujor-emmanuel/json-schema branch=winshift/c-a3d8751ae444 draft=tru...
- 2026-12-22T20:44:52.300Z pr.opened repo=hyperjump-io/json-schema clusterId=c-7d393fa7fe6e url=https://github.com/egbujor-emmanuel/json-schema/pull/3 number=3 fork=egbujor-emmanuel/json-schema branch=winshift/c-7d393fa7fe6e draft=tru...
- 2026-12-22T20:45:00.599Z pr.opened repo=hyperjump-io/json-schema clusterId=c-98caf2ce4673 url=https://github.com/egbujor-emmanuel/json-schema/pull/5 number=5 fork=egbujor-emmanuel/json-schema branch=winshift/c-98caf2ce4673 draft=tru...
- 2026-12-22T20:45:08.482Z pr.opened repo=hyperjump-io/json-schema clusterId=c-d8ebed0365c7 url=https://github.com/egbujor-emmanuel/json-schema/pull/4 number=4 fork=egbujor-emmanuel/json-schema branch=winshift/c-d8ebed0365c7 draft=tru...
- 2026-12-22T20:45:08.554Z patient.start repo=sindresorhus/trash-cli resumed=false
- 2026-12-22T20:52:24.315Z pr.opened repo=sindresorhus/trash-cli clusterId=c-e8a59203d3ee url=https://github.com/egbujor-emmanuel/trash-cli/pull/1 number=1 fork=egbujor-emmanuel/trash-cli branch=winshift/c-e8a59203d3ee draft=true crea...
- 2026-12-22T20:52:24.404Z watch.round round=1 startedAt=2026-12-22T20:52:24.404Z nextAt=2026-12-22T21:22:24.404Z
- 2026-12-22T20:59:42.805Z pr.opened repo=hyperjump-io/json-schema clusterId=c-1b0c18325fa1 url=https://github.com/egbujor-emmanuel/json-schema/pull/1 number=1 fork=egbujor-emmanuel/json-schema branch=winshift/c-1b0c18325fa1 draft=tru...
- 2026-12-22T21:22:24.421Z watch.round round=2 startedAt=2026-12-22T21:22:24.421Z nextAt=2026-12-22T21:52:24.421Z
- 2026-12-22T21:52:24.427Z watch.round round=3 startedAt=2026-12-22T21:52:24.426Z nextAt=2026-12-22T22:22:24.426Z
- 2026-12-22T22:22:24.437Z watch.round round=4 startedAt=2026-12-22T22:22:24.437Z nextAt=2026-12-22T22:52:24.437Z
- 2026-12-22T22:52:24.444Z watch.round round=5 startedAt=2026-12-22T22:52:24.444Z nextAt=2026-12-22T23:22:24.444Z
- 2026-12-22T23:22:24.460Z watch.round round=6 startedAt=2026-12-22T23:22:24.460Z nextAt=2026-12-22T23:52:24.460Z
- 2026-12-22T23:52:24.471Z watch.round round=7 startedAt=2026-12-22T23:52:24.471Z nextAt=2026-12-23T00:22:24.471Z
- 2026-12-23T00:22:24.489Z watch.round round=8 startedAt=2026-12-23T00:22:24.489Z nextAt=2026-12-23T00:52:24.489Z
- 2026-12-23T00:52:24.503Z watch.round round=9 startedAt=2026-12-23T00:52:24.503Z nextAt=2026-12-23T01:22:24.503Z
- 2026-12-23T01:22:24.513Z watch.round round=10 startedAt=2026-12-23T01:22:24.513Z nextAt=2026-12-23T01:52:24.513Z
- 2026-12-23T01:46:28.845Z night.end date=2026-12-22 patients=2
