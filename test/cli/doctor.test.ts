import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { doctorCommand, renderTable } from '../../src/cli/doctor.ts';
import { realHost, runChecks } from '../../src/cli/doctor-checks.ts';
import type { DoctorHost } from '../../src/cli/doctor-checks.ts';
import { createRedactor } from '../../src/util/redact.ts';
import type { Patient } from '../../src/night/patients.ts';
import type { SonarClient } from '../../src/sonar/client.ts';
import type { GithubClient } from '../../src/witness/github.ts';

async function withTirion(body: (tirion: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'winshift-doctor-test-'));
  try {
    const tirion = join(dir, 'tirion.exe');
    await writeFile(tirion, '');
    await body(tirion);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function host(tirion: string, extra: Partial<DoctorHost> = {}, env: NodeJS.ProcessEnv = {}): DoctorHost {
  return {
    env: { ...process.env, WINSHIFT_TIRION: tirion, GITHUB_TOKEN: 'secret-token-value', SystemRoot: 'C:\\Windows', ...env },
    platform: 'win32',
    nodeVersion: '24.1.0',
    run: async (file, args) => (file.endsWith('reg.exe') ? { ok: true, stdout: '    LongPathsEnabled    REG_DWORD    0x1' } : { ok: true, stdout: args[0] === 'config' ? 'true' : 'git version 2.50.0' }),
    fileExists: () => true,
    symlinkProblem: async () => undefined,
    freeGb: async () => 50,
    ...extra,
  };
}

test('doctor prints a table, never the token, and exits 0 when everything required is there', async () => {
  await withTirion(async (tirion) => {
    const result = await doctorCommand([], host(tirion));
    assert.equal(result.code, 0, result.stdout);
    for (const name of ['Node.js', 'git', 'npm', 'Tirion binary', 'GITHUB_TOKEN', 'Windows long paths', 'Symlink privilege', 'git core.autocrlf']) assert.ok(result.stdout.includes(name), name);
    assert.ok(!result.stdout.includes('secret-token-value'));
    assert.match(result.stdout, /Everything required is in place/);
  });
});

test('doctor warns at 5 GB free, fails below 3 GB, and is quiet at 50 GB', async () => {
  await withTirion(async (tirion) => {
    const warn = await doctorCommand([], host(tirion, { freeGb: async () => 5 }));
    assert.equal(warn.code, 0, warn.stdout);
    assert.match(warn.stdout, /Free disk\s+warn/);
    const fail = await doctorCommand([], host(tirion, { freeGb: async () => 2 }));
    assert.equal(fail.code, 1);
    assert.match(fail.stdout, /Missing: Free disk/);
    const ok = await doctorCommand([], host(tirion));
    assert.match(ok.stdout, /Free disk\s+ok/);
  });
});

test('doctor exits 1 and names what is missing: old Node, no git, no token, no Tirion', async () => {
  const result = await doctorCommand([], host(join(tmpdir(), 'no-such-tirion.exe'), { nodeVersion: '22.1.0', run: async () => ({ ok: false, stdout: '' }) }, { GITHUB_TOKEN: '' }));
  assert.equal(result.code, 1);
  assert.match(result.stdout, /Missing: Node\.js, git, Tirion binary, GITHUB_TOKEN/);
});

test('doctor names WINSHIFT_GIT when git is in no fixed place, and never searches PATH', async () => {
  await withTirion(async (tirion) => {
    const runs: string[] = [];
    const checks = await runChecks(host(tirion, { fileExists: (path) => !path.endsWith('git.exe'), run: async (file) => (runs.push(file), { ok: true, stdout: 'x' }) }));
    const git = checks.find((check) => check.name === 'git');
    assert.equal(git?.status, 'MISSING');
    assert.match(git?.detail ?? '', /WINSHIFT_GIT/);
    assert.ok(!runs.includes('git'));
  });
});

test('the Windows facts are warnings, not failures: long paths off, no symlink privilege', async () => {
  await withTirion(async (tirion) => {
    const off = host(tirion, { run: async (file) => (file.endsWith('reg.exe') ? { ok: true, stdout: 'LongPathsEnabled REG_DWORD 0x0' } : { ok: true, stdout: 'x' }), symlinkProblem: async () => 'EPERM: operation not permitted' });
    const checks = await runChecks(off);
    assert.equal(checks.find((check) => check.name === 'Windows long paths')?.status, 'warn');
    assert.match(checks.find((check) => check.name === 'Symlink privilege')?.detail ?? '', /EPERM/);
    assert.equal((await doctorCommand([], off)).code, 0);
    const reg = checks.find((check) => check.name === 'Windows long paths');
    assert.ok(reg);
    const unreadable = await runChecks(host(tirion, { run: async () => ({ ok: false, stdout: '' }) }));
    assert.match(unreadable.find((check) => check.name === 'Windows long paths')?.detail ?? '', /could not read/);
  });
});

test('reg.exe is called by absolute path, and other platforms skip the registry', async () => {
  await withTirion(async (tirion) => {
    const calls: string[] = [];
    await runChecks(host(tirion, { run: async (file) => { calls.push(file); return { ok: true, stdout: 'x' }; } }));
    assert.ok(calls.includes(join('C:\\Windows', 'System32', 'reg.exe')));
    calls.length = 0;
    const linux = await runChecks(host(tirion, { platform: 'linux', run: async (file) => { calls.push(file); return { ok: true, stdout: 'x' }; } }));
    assert.equal(calls.some((file) => file.endsWith('reg.exe')), false);
    assert.equal(linux.find((check) => check.name === 'Windows long paths')?.detail, 'not Windows');
  });
});

const PATIENTS: Patient[] = [
  { upstream: 'hyperjump-io/json-schema', sonar: { organization: 'egbujor-emmanuel', projectKey: 'egbujor-emmanuel_json-schema' } },
  { upstream: 'sindresorhus/trash-cli' },
];

function sonarHost(tirion: string, answers: { project?: Awaited<ReturnType<SonarClient['project']>>; mainBranch?: Awaited<ReturnType<SonarClient['mainBranch']>>; secret?: Awaited<ReturnType<GithubClient['json']>>; patients?: () => Promise<Patient[]> } = {}): { host: DoctorHost; paths: string[]; tokens: string[] } {
  const paths: string[] = [];
  const tokens: string[] = [];
  const sonar = { project: async (key: string) => (paths.push(`sonar ${key}`), answers.project ?? { ok: true as const, value: { key } }), mainBranch: async () => answers.mainBranch ?? { ok: true as const, value: 'master' } } as unknown as SonarClient;
  const github = (token: string) => ({ json: async (_method: string, path: string) => (tokens.push(token), paths.push(path), answers.secret ?? { ok: true as const, status: 200, value: undefined }) }) as unknown as GithubClient;
  return { host: host(tirion, { patients: answers.patients ?? (async () => PATIENTS), sonar, github }), paths, tokens };
}

test('doctor checks, for each patient with a sonar project, that the project exists and the fork has the SONAR_TOKEN secret (by name)', async () => {
  await withTirion(async (tirion) => {
    const ok = sonarHost(tirion);
    const result = await doctorCommand([], ok.host);
    assert.equal(result.code, 0, result.stdout);
    assert.match(result.stdout, /SonarQube egbujor-emmanuel_json-schema\s+ok\s+yes\s+the project exists, main branch master/);
    assert.match(result.stdout, /SONAR_TOKEN on egbujor-emmanuel\/json-schema\s+ok\s+yes/);
    assert.deepEqual(ok.paths, ['sonar egbujor-emmanuel_json-schema', '/repos/egbujor-emmanuel/json-schema/actions/secrets/SONAR_TOKEN']);
    assert.deepEqual(ok.tokens, ['secret-token-value']);
    assert.ok(!result.stdout.includes('secret-token-value'));
  });
});

test('doctor fails with a clear message for a missing project (404) or a missing secret (404), and only warns when it cannot tell', async () => {
  await withTirion(async (tirion) => {
    const missing = await doctorCommand([], sonarHost(tirion, { project: { ok: false, kind: 'not-found', status: 404, detail: 'HTTP 404' }, secret: { ok: false, kind: 'not-found', status: 404, detail: 'Not Found' } }).host);
    assert.equal(missing.code, 1);
    assert.match(missing.stdout, /has no public project egbujor-emmanuel_json-schema \(HTTP 404\)/);
    assert.match(missing.stdout, /egbujor-emmanuel\/json-schema has no secret named SONAR_TOKEN \(HTTP 404\)/);
    assert.match(missing.stdout, /Missing: SonarQube egbujor-emmanuel_json-schema, SONAR_TOKEN on egbujor-emmanuel\/json-schema/);
    const unsure = await doctorCommand([], sonarHost(tirion, { project: { ok: false, kind: 'network', detail: 'fetch failed' }, secret: { ok: false, kind: 'forbidden', status: 403, detail: 'Resource not accessible' } }).host);
    assert.equal(unsure.code, 0, unsure.stdout);
    assert.match(unsure.stdout, /could not check: network: fetch failed/);
    assert.match(unsure.stdout, /could not check: forbidden: Resource not accessible/);
  });
});

test('doctor only warns when the project exists but its main branch cannot be read', async () => {
  await withTirion(async (tirion) => {
    const result = await doctorCommand([], sonarHost(tirion, { mainBranch: { ok: false, kind: 'invalid-response', detail: 'the branches answer has no main branch with a valid name' } }).host);
    assert.equal(result.code, 0, result.stdout);
    assert.match(result.stdout, /SonarQube egbujor-emmanuel_json-schema\s+warn\s+no\s+the project exists, but its main branch could not be read: invalid-response/);
  });
});

test('doctor makes no SonarQube check without patients or sonar projects, reports a bad patients.json, and cannot check the secret without a token', async () => {
  await withTirion(async (tirion) => {
    const none = await doctorCommand([], host(tirion));
    assert.ok(!none.stdout.includes('SonarQube'));
    const plain = await doctorCommand([], sonarHost(tirion, { patients: async () => [{ upstream: 'a/b' }] }).host);
    assert.ok(!plain.stdout.includes('SonarQube'));
    const broken = await doctorCommand([], sonarHost(tirion, { patients: async () => { throw new Error('patients.json[0].sonar.projectKey must match /x/'); } }).host);
    assert.equal(broken.code, 1);
    assert.match(broken.stdout, /patients\.json\s+MISSING\s+yes\s+patients\.json\[0\]\.sonar\.projectKey must match/);
    const noToken = sonarHost(tirion);
    const result = await doctorCommand([], { ...noToken.host, env: { ...noToken.host.env, GITHUB_TOKEN: '' } });
    assert.match(result.stdout, /SONAR_TOKEN on egbujor-emmanuel\/json-schema\s+warn\s+no\s+cannot check without a token: GITHUB_TOKEN is not set/);
    assert.deepEqual(noToken.paths, ['sonar egbujor-emmanuel_json-schema']);
    const unwired = await runChecks({ ...noToken.host, github: undefined, sonar: undefined });
    assert.equal(unwired.filter((check) => check.detail === 'not checked').length, 2);
  });
});

test('doctor --patients names the file, and anything else after it is refused', async () => {
  assert.equal((await doctorCommand(['--patients'])).code, 2);
  assert.match((await doctorCommand(['--patients', 'a', 'b'])).stderr, /needs exactly one file/);
  assert.match((await doctorCommand(['--patients', ''])).stderr, /needs exactly one file/);
  await withTirion(async (tirion) => {
    assert.equal((await doctorCommand(['--patients', 'some.json'], host(tirion))).code, 0);
  });
});

test('the real host reads patients.json from the file it is given, an absent file is no patient, an invalid one throws', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'winshift-doctor-patients-'));
  try {
    const file = join(dir, 'p.json');
    assert.deepEqual(await realHost(file).patients?.(), []);
    await writeFile(file, JSON.stringify([{ upstream: 'a/b', sonar: { organization: 'o', projectKey: 'k' } }]));
    assert.deepEqual(await realHost(file).patients?.(), [{ upstream: 'a/b', sonar: { organization: 'o', projectKey: 'k' } }]);
    await writeFile(file, JSON.stringify([{ upstream: 'a/b', sonar: { organization: 'o', projectKey: 'a b' } }]));
    await assert.rejects(async () => realHost(file).patients?.(), /sonar\.projectKey must match/);
    assert.equal(typeof realHost(file).sonar?.projectUrl, 'function');
    assert.equal(typeof realHost(file).github?.('t').json, 'function');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('doctor prints <HOME> and <TMP> for the profile and temp paths, and the columns still line up', async () => {
  await withTirion(async (tirion) => {
    const home = dirname(tirion);
    const redact = createRedactor({ home, tmp: 'C:\\Fake Person\\Temp', realpath: (path) => path });
    const problem = 'EPERM: symlink C:\\Fake Person\\Temp\\winshift-doctor-1\\a';
    const result = await doctorCommand([], host(tirion, { symlinkProblem: async () => problem }), redact);
    assert.equal(result.code, 0, result.stdout);
    assert.match(result.stdout, /Tirion binary\s+ok\s+yes\s+<HOME>[\\/]tirion\.exe/);
    assert.match(result.stdout, /Symlink privilege\s+\w+\s+no\s+.*<TMP>[\\/]winshift-doctor-1/);
    assert.ok(!result.stdout.includes('Fake Person'));
    assert.ok(!result.stdout.includes(home));
    const lines = result.stdout.split('\n');
    const header = lines[0] ?? '';
    const table = lines.slice(0, lines.indexOf(''));
    assert.ok(table.length > 2);
    for (const line of table) {
      assert.equal(line.slice(header.indexOf('Status') - 2, header.indexOf('Status')), '  ', line);
      assert.match(line.slice(header.indexOf('Required') - 2, header.indexOf('Required')), /^ {2}$/, line);
      assert.match(line.slice(header.indexOf('Detail') - 2, header.indexOf('Detail')), /^ {2}$/, line);
    }
  });
});

test('renderTable measures its columns after redaction', () => {
  const redact = createRedactor({ home: 'C:\\Users\\Jane Doe', tmp: 'C:\\Fake\\Tmp', realpath: (path) => path });
  const table = renderTable([{ name: 'C:\\Users\\Jane Doe\\x', status: 'ok', required: true, detail: 'fine' }, { name: 'b', status: 'warn', required: false, detail: 'd' }], redact);
  const lines = table.split('\n');
  assert.equal(lines[0]?.indexOf('Status'), lines[1]?.indexOf('ok'));
  assert.equal(lines[0]?.indexOf('Status'), lines[2]?.indexOf('warn'));
  assert.ok(lines[1]?.startsWith('<HOME>\\x'));
});

test('doctor refuses arguments, the table aligns its columns, and the real host answers', async () => {
  assert.equal((await doctorCommand(['--x'])).code, 2);
  const table = renderTable([{ name: 'a', status: 'ok', required: true, detail: 'fine' }, { name: 'long name', status: 'MISSING', required: false, detail: 'gone' }]);
  assert.equal(table.split('\n')[0]?.indexOf('Status'), table.split('\n')[1]?.indexOf('ok'));
  const real = realHost();
  assert.equal(await real.symlinkProblem() === undefined || typeof (await real.symlinkProblem()) === 'string', true);
  const git = await real.run(process.execPath, ['--version']);
  assert.ok(git.ok && git.stdout.startsWith('v'));
  assert.equal((await real.run(join(tmpdir(), 'definitely-missing-program'), [])).ok, false);
});
