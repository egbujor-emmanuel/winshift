import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { doctorCommand, renderTable } from '../../src/cli/doctor.ts';
import { realHost, runChecks } from '../../src/cli/doctor-checks.ts';
import type { DoctorHost } from '../../src/cli/doctor-checks.ts';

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
