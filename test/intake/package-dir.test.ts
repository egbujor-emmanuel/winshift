import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import { assertPackageDir, packageCwd, packageDirProblem } from '../../src/intake/package-dir.ts';
import { runIntake } from '../../src/intake/run.ts';
import { berryArguments, parseYarnrc, readBerry, yarnMajor } from '../../src/intake/yarnrc.ts';

const OPTIONS = { timeoutMs: 60_000, maxOutputBytes: 5_000_000, packageDir: 'packages/a' };
const dirs: string[] = [];

after(async () => {
  for (const dir of dirs) await rm(dir, { recursive: true, force: true });
});

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'winshift-pkgdir-'));
  dirs.push(dir);
  return dir;
}

/** The fake Vitest: records its cwd and arguments next to the report and fails one test of `src/x.test.ts`. */
const FAKE_VITEST = [
  "import { writeFileSync } from 'node:fs';",
  "import { join } from 'node:path';",
  "const out = process.argv.find((arg) => arg.startsWith('--outputFile=')).slice('--outputFile='.length);",
  "writeFileSync(`${out}.seen.json`, JSON.stringify({ cwd: process.cwd(), args: process.argv.slice(2) }));",
  "const name = join(process.cwd(), 'src', 'x.test.ts');",
  "const assertionResults = [{ fullName: 'ok', status: 'passed', failureMessages: [] }, { fullName: 'bad', status: 'failed', failureMessages: ['AssertionError: boom'] }];",
  'writeFileSync(out, JSON.stringify({ numTotalTests: 2, numPassedTests: 1, numFailedTests: 1, numPendingTests: 0, testResults: [{ name, status: "failed", assertionResults }] }));',
  'process.exit(1);',
].join('\n');

/** A monorepo: root package.json without a test script, `packages/a` with a Vitest script and a fake runner. */
async function monorepo(extra: Record<string, string> = {}): Promise<string> {
  const dir = await tempDir();
  await writeFile(join(dir, 'package.json'), JSON.stringify({ private: true, workspaces: ['packages/*'] }));
  await writeFile(join(dir, 'yarn.lock'), '');
  const pkg = join(dir, 'packages', 'a');
  await mkdir(pkg, { recursive: true });
  await writeFile(join(pkg, 'package.json'), JSON.stringify({ name: 'a', scripts: { test: 'vitest run' }, devDependencies: { vitest: '*' } }));
  const runner = join(dir, 'node_modules', 'vitest');
  await mkdir(runner, { recursive: true });
  await writeFile(join(runner, 'package.json'), JSON.stringify({ name: 'vitest', bin: { vitest: 'cli.mjs' } }));
  await writeFile(join(runner, 'cli.mjs'), FAKE_VITEST);
  for (const [name, text] of Object.entries(extra)) await writeFile(join(dir, name), text);
  return dir;
}

describe('packageDir validation', () => {
  test('accepts a plain relative POSIX path', () => {
    for (const ok of ['packages/kaoto-web', 'a', 'apps/web/ui', 'packages/@scope/x']) assert.equal(packageDirProblem(ok), undefined, ok);
    assert.equal(assertPackageDir('packages/a'), 'packages/a');
  });

  test('refuses "..", absolute paths, a leading "-", NUL and the other unusable shapes', () => {
    const bad = ['..', '../x', 'a/../b', '/etc', 'C:/x', 'C:\\x', '-rf', 'a\0b', 'a\\b', '', 'a//b', './a', 'a/.', 'a/', 42, undefined, null, ['a']];
    for (const value of bad) {
      assert.notEqual(packageDirProblem(value), undefined, JSON.stringify(value));
      assert.throws(() => assertPackageDir(value), TypeError, JSON.stringify(value));
    }
    assert.match(packageDirProblem('..') ?? '', /"\.\."/);
    assert.match(packageDirProblem('/etc') ?? '', /relative/);
    assert.match(packageDirProblem('-x') ?? '', /"-"/);
    assert.match(packageDirProblem('a\0b') ?? '', /NUL/);
    assert.match(packageDirProblem('x'.repeat(300)) ?? '', /longer than/);
  });

  test('allowlist: refuses shell and YAML metacharacters, accepts plain package and release paths', () => {
    for (const bad of ['x;curl a|sh', 'a b', '$(id)', '${{ secrets.X }}', 'a:b', 'a#b', '`id`', "a'b", 'a"b', 'a&b', 'é']) {
      const expected = bad === 'a:b' ? /not absolute/ : /may only contain/; // `a:b` reads as a drive letter: refused by the earlier check
      assert.match(packageDirProblem(bad) ?? '', expected, bad);
      assert.throws(() => assertPackageDir(bad, 'yarnPath'), /^TypeError: yarnPath |yarnPath (may only contain|must be relative)/, bad);
    }
    assert.match(packageDirProblem('dir/a:b') ?? '', /may only contain/);
    for (const ok of ['packages/kaoto-web', '.yarn/releases/yarn-4.18.1.cjs', '@scope/pkg', 'a+b/c_d']) assert.equal(packageDirProblem(ok), undefined, ok);
  });

  test('packageCwd joins under the repository, and is the repository without one', () => {
    assert.equal(packageCwd('R', undefined), 'R');
    assert.equal(packageCwd('R', 'packages/a'), join('R', 'packages', 'a'));
    assert.throws(() => packageCwd('R', '../x'), /\.\./);
  });
});

describe('runIntake with a packageDir', () => {
  test('runs the package runner in the package, with test paths relative to it', async () => {
    const dir = await monorepo();
    const result = await runIntake(dir, join(dir, 'run'), OPTIONS);
    assert.equal(result.status, 'completed', JSON.stringify(result));
    if (result.status !== 'completed') return;
    assert.equal(result.runner, 'vitest');
    assert.equal(result.packageManager, 'yarn', 'the lockfile is at the repository root');
    assert.deepEqual([result.totals.total, result.totals.failed], [2, 1]);
    assert.equal(result.failures[0]?.file, 'src/x.test.ts');
    const seen = JSON.parse(await readFile(join(dir, 'run', 'reporter.json.seen.json'), 'utf8')) as { cwd: string; args: string[] };
    assert.equal(seen.cwd, join(dir, 'packages', 'a'));
  });

  test('files go on the command line relative to the package', async () => {
    const dir = await monorepo();
    await runIntake(dir, join(dir, 'run'), { ...OPTIONS, files: ['src/x.test.ts'] });
    const seen = JSON.parse(await readFile(join(dir, 'run', 'reporter.json.seen.json'), 'utf8')) as { args: string[] };
    assert.equal(seen.args.at(-1), 'src/x.test.ts');
  });

  test('without packageDir the root has no test script', async () => {
    const dir = await monorepo();
    const result = await runIntake(dir, join(dir, 'run'), { timeoutMs: 60_000, maxOutputBytes: 5_000_000 });
    assert.equal(result.status, 'unsupported');
    if (result.status === 'unsupported') assert.equal(result.reason, 'no-test-script');
  });

  test('a packageDir that is missing is a typed result, an unusable one is refused', async () => {
    const dir = await monorepo();
    const missing = await runIntake(dir, join(dir, 'run'), { ...OPTIONS, packageDir: 'packages/none' });
    assert.equal(missing.status === 'unsupported' && missing.reason, 'no-package-json');
    for (const packageDir of ['..', '/etc', '-x', 'a\0b']) {
      await assert.rejects(runIntake(dir, join(dir, 'run'), { ...OPTIONS, packageDir }), /packageDir/, packageDir);
    }
  });

  test("nodeLinker: pnp fails with a clear Plug'n'Play message instead of guessing", async () => {
    const dir = await monorepo({ '.yarnrc.yml': 'nodeLinker: pnp\n' });
    const result = await runIntake(dir, join(dir, 'run'), OPTIONS);
    assert.equal(result.status, 'unsupported');
    if (result.status !== 'unsupported') return;
    assert.equal(result.reason, 'pnp-not-supported');
    assert.match(result.detail, /Plug'n'Play is not supported/);
  });

  test('nodeLinker: node-modules runs as usual', async () => {
    const dir = await monorepo({ '.yarnrc.yml': 'nodeLinker: node-modules\nenableScripts: false\n' });
    assert.equal((await runIntake(dir, join(dir, 'run'), OPTIONS)).status, 'completed');
  });
});

describe('.yarnrc.yml', () => {
  test('reads yarnPath and nodeLinker with a plain line split', () => {
    const rc = parseYarnrc('# comment\nyarnPath: .yarn/releases/yarn-4.18.1.cjs\nnodeLinker: "node-modules" # trailing\nenableScripts: false\n  yarnPath: indented.cjs\r\n');
    assert.deepEqual(rc, { yarnPath: '.yarn/releases/yarn-4.18.1.cjs', nodeLinker: 'node-modules' });
    assert.deepEqual(parseYarnrc("yarnPath: '.yarn/y.cjs'\r\nnodeLinker: pnp\r\n"), { yarnPath: '.yarn/y.cjs', nodeLinker: 'pnp' });
    assert.deepEqual(parseYarnrc(''), {});
    assert.deepEqual(parseYarnrc('yarnPath:\n: x\n'), {});
  });

  test('a 50,000-space near miss of a comment is read in linear time', () => {
    const value = `a${' '.repeat(50_000)}b`;
    const started = performance.now();
    assert.deepEqual(parseYarnrc(`yarnPath: ${value}\n`), { yarnPath: value });
    assert.ok(performance.now() - started < 100, 'took 100 ms or more');
    assert.deepEqual(parseYarnrc('yarnPath: x#y # c\nnodeLinker: pnp #c\n'), { yarnPath: 'x#y', nodeLinker: 'pnp' });
  });

  test('berry is yarn@2+ in packageManager or a yarnPath; Yarn 1 is not berry', async () => {
    assert.equal(yarnMajor('yarn@4.18.1'), 4);
    assert.equal(yarnMajor('yarn@1.22.22'), 1);
    assert.equal(yarnMajor('pnpm@9.0.0'), undefined);
    assert.equal(yarnMajor(undefined), undefined);
    const make = async (pkg: object, rc?: string): Promise<string> => {
      const dir = await tempDir();
      await writeFile(join(dir, 'package.json'), JSON.stringify(pkg));
      if (rc !== undefined) await writeFile(join(dir, '.yarnrc.yml'), rc);
      return dir;
    };
    assert.equal((await readBerry(await make({ packageManager: 'yarn@4.18.1' }))).berry, true);
    assert.equal((await readBerry(await make({}, 'yarnPath: .yarn/y.cjs\n'))).berry, true);
    assert.equal((await readBerry(await make({ packageManager: 'yarn@1.22.22' }))).berry, false);
    assert.equal((await readBerry(await make({}))).berry, false);
    assert.equal((await readBerry(await tempDir())).berry, false);
  });

  test('berry arguments: immutable, and skip-build unless the patient opts in', () => {
    assert.deepEqual(berryArguments(false), ['install', '--immutable', '--mode=skip-build']);
    assert.deepEqual(berryArguments(true), ['install', '--immutable']);
  });
});
