# WinShift morning report 2026-12-23

1 patients, 76 events, Tirion cost $0.0905.

## Summary

### Fixed, proven on both platforms

- sindresorhus/trash-cli `c-e8a59203d3ee` OTHER: accepted after 1 round(s) - https://github.com/egbujor-emmanuel/trash-cli/pull/1

### Needs you

Nothing needs you.

### Deferred: rate-limited, retry next night

Nothing was deferred.

### Other results

None.

## sindresorhus/trash-cli

- Commit: `aa34e93727b2cc1fec5aa37761fd37f5aea11544`
- Windows run: completed: total 5, passed 0, failed 5, skipped 0
- Flaky tests: 0 (0)
- Linux witness: run 51333161372 success, windows-only 5, fails everywhere 0

### Clusters

- `c-e8a59203d3ee` **OTHER** - accepted: accepted after 1 round(s)
  - evidence: `AssertionError: t.false()`
  - tests: 5
  - Tirion cost: $0.0905, session `sess_671e6ffd914d5acb`
  - SonarQube gate: passed - no quality gate on main at 7288bdf (SonarQube has no new-code period for egbujor-emmanuel_trash-cli); 0 issues dated after the patient commit aa34e93, 3 older issues not counted - https://sonarcloud.io/dashboard?id=egbujor-emmanuel_trash-cli
  - draft PR: https://github.com/egbujor-emmanuel/trash-cli/pull/1

## Watch

- round 1 at 2026-12-23T12:38:04.483Z: retried 0 (accepted 0), new failures 0, fixed upstream 0, unchanged 0, PRs rechecked 0
- round 2 at 2026-12-23T13:08:04.641Z: retried 0 (accepted 0), new failures 0, fixed upstream 0, unchanged 0, PRs rechecked 0

## Timeline

- 2026-12-23T12:30:16.442Z night.start date=2026-12-23 hours=0.75 stopAt=2026-12-23T13:15:16.380Z patients=[sindresorhus/trash-cli]
- 2026-12-23T12:30:17.047Z patient.start repo=sindresorhus/trash-cli resumed=false
- 2026-12-23T12:38:04.420Z pr.opened repo=sindresorhus/trash-cli clusterId=c-e8a59203d3ee url=https://github.com/egbujor-emmanuel/trash-cli/pull/1 number=1 fork=egbujor-emmanuel/trash-cli branch=winshift/c-e8a59203d3ee draft=true crea...
- 2026-12-23T12:38:04.483Z watch.round round=1 startedAt=2026-12-23T12:38:04.483Z nextAt=2026-12-23T13:08:04.483Z
- 2026-12-23T13:08:04.654Z watch.round round=2 startedAt=2026-12-23T13:08:04.641Z nextAt=2026-12-23T13:38:04.641Z
- 2026-12-23T13:15:16.433Z night.end date=2026-12-23 patients=1
