# WinShift morning report 2026-12-23

1 patients, 76 events, Tirion cost $0.0811.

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
- Linux witness: run 51344608742 success, windows-only 5, fails everywhere 0

### Clusters

- `c-e8a59203d3ee` **OTHER** - accepted: accepted after 1 round(s)
  - evidence: `AssertionError: t.false()`
  - tests: 5
  - Tirion cost: $0.0811, session `sess_6606dfc594609f00`
  - SonarQube gate: passed - no quality gate on main at b3e4e84 (SonarQube has no new-code period for egbujor-emmanuel_trash-cli); 0 issues dated after the patient commit aa34e93, 3 older issues not counted - https://sonarcloud.io/dashboard?id=egbujor-emmanuel_trash-cli
  - draft PR: https://github.com/egbujor-emmanuel/trash-cli/pull/1

## Watch

- round 1 at 2026-12-23T13:37:34.533Z: retried 0 (accepted 0), new failures 0, fixed upstream 0, unchanged 0, PRs rechecked 0
- round 2 at 2026-12-23T14:07:34.578Z: retried 0 (accepted 0), new failures 0, fixed upstream 0, unchanged 0, PRs rechecked 0

## Timeline

- 2026-12-23T13:27:48.227Z night.start date=2026-12-23 hours=0.75 stopAt=2026-12-23T14:12:48.197Z patients=[sindresorhus/trash-cli]
- 2026-12-23T13:27:48.397Z patient.start repo=sindresorhus/trash-cli resumed=false
- 2026-12-23T13:37:34.372Z pr.opened repo=sindresorhus/trash-cli clusterId=c-e8a59203d3ee url=https://github.com/egbujor-emmanuel/trash-cli/pull/1 number=1 fork=egbujor-emmanuel/trash-cli branch=winshift/c-e8a59203d3ee draft=true crea...
- 2026-12-23T13:37:34.534Z watch.round round=1 startedAt=2026-12-23T13:37:34.533Z nextAt=2026-12-23T14:07:34.533Z
- 2026-12-23T14:07:34.581Z watch.round round=2 startedAt=2026-12-23T14:07:34.578Z nextAt=2026-12-23T14:37:34.578Z
- 2026-12-23T14:12:48.231Z night.end date=2026-12-23 patients=1
