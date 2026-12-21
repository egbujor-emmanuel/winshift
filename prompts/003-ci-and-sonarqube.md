Read PRD.md and AGENTS.md first.

Task: continuous integration with SonarQube Cloud analysis, so the quality gate runs on every push to main.

Facts:
- SonarQube Cloud organization `egbujor-emmanuel`, project key `egbujor-emmanuel_winshift` (already created, public, default "Sonar way" quality gate; do not change or weaken the gate). The repository secret `SONAR_TOKEN` is already set on `egbujor-emmanuel/winshift`.
- This machine has `core.autocrlf=true`, so files get CRLF in the working copy.

1. `.gitattributes`: `* text=auto eol=lf`, plus binary markers for common binary types. Then renormalise the repository (`git add --renormalize .`) so every tracked text file is LF in the index.

2. `sonar-project.properties`: organization, project key, `sonar.sources=src,bin`, `sonar.tests=test`, `sonar.javascript.lcov.reportPaths=coverage/lcov.info`, `sonar.exclusions` for `runs/**`, `prompts/**`, `.reference/**`, `coverage/**`; `sonar.coverage.exclusions` for `test/**` and `bin/**`.

3. `.github/workflows/ci.yml`:
   - Triggers: push to main, pull_request, workflow_dispatch.
   - `permissions: contents: read` at the top; every action pinned to a full commit SHA with the version in a comment (look up the current SHAs for `actions/checkout`, `actions/setup-node` and `SonarSource/sonarqube-scan-action` with `gh api`, do not guess them; if network to api.github.com is refused, stop and say so).
   - Job `test`: matrix `os: [ubuntu-latest, windows-latest]`, Node 24, `npm ci`, `npm run typecheck`, `npm test`. WinShift is a Windows tool, so the Windows leg is required.
   - Job `sonar` (ubuntu-latest, needs `test`): `fetch-depth: 0`, `npm ci`, `npm run coverage`, then the SonarQube scan action with `SONAR_TOKEN` from secrets, and wait for the quality gate result (`-Dsonar.qualitygate.wait=true`) so a failing gate fails the job.
   - Skip the sonar job on pull requests from forks (no secret there).

4. `coverage` script: make sure `npm run coverage` writes `coverage/lcov.info` and passes locally.

5. Run `npm test`, `npm run typecheck` and `npm run coverage` locally until they pass. Commit with `ci: Windows and Ubuntu tests with SonarQube Cloud analysis and quality gate`. Do not push.
