import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import { detectFromPackage, detectPackageManager, detectProject } from '../../src/intake/detect.ts';
import type { Detection } from '../../src/intake/detect.ts';

function runnerOf(pkg: unknown, lockfiles: string[] = []): string {
  const result = detectFromPackage(pkg, lockfiles);
  assert.ok(result.supported, result.supported ? '' : result.detail);
  return result.runner;
}

function reasonOf(result: Detection): string {
  assert.ok(!result.supported, 'expected unsupported');
  return result.reason;
}

describe('package manager from the lockfile', () => {
  test('each lockfile', () => {
    assert.deepEqual(detectPackageManager(['package-lock.json']), { packageManager: 'npm', lockfile: 'package-lock.json' });
    assert.equal(detectPackageManager(['pnpm-lock.yaml']).packageManager, 'pnpm');
    assert.equal(detectPackageManager(['yarn.lock']).packageManager, 'yarn');
    assert.equal(detectPackageManager(['bun.lock']).packageManager, 'bun');
    assert.equal(detectPackageManager(['bun.lockb']).packageManager, 'bun');
  });
  test('no lockfile means npm without one', () => {
    assert.deepEqual(detectPackageManager([]), { packageManager: 'npm', lockfile: undefined });
  });
});

describe('test runner from scripts.test', () => {
  test('plain runners', () => {
    assert.equal(runnerOf({ scripts: { test: 'vitest run' } }), 'vitest');
    assert.equal(runnerOf({ scripts: { test: 'jest --coverage' } }), 'jest');
    assert.equal(runnerOf({ scripts: { test: 'mocha "test/**/*.js"' } }), 'mocha');
    assert.equal(runnerOf({ scripts: { test: 'ava' } }), 'ava');
  });
  test('chains skip linters: xo && ava', () => {
    assert.equal(runnerOf({ scripts: { test: 'xo && ava' } }), 'ava');
    assert.equal(runnerOf({ scripts: { test: 'tsc --noEmit; eslint . | cat && vitest run' } }), 'vitest');
  });
  test('wrappers and paths: c8, npx, cross-env, node_modules/.bin, .cmd', () => {
    assert.equal(runnerOf({ scripts: { test: 'c8 ava' } }), 'ava');
    assert.equal(runnerOf({ scripts: { test: 'npx jest' } }), 'jest');
    assert.equal(runnerOf({ scripts: { test: 'cross-env NODE_ENV=test mocha' } }), 'mocha');
    assert.equal(runnerOf({ scripts: { test: '.\\node_modules\\.bin\\vitest.cmd run' } }), 'vitest');
  });
  test('node --test with and without paths', () => {
    const plain = detectFromPackage({ scripts: { test: 'node --test' } });
    assert.ok(plain.supported && plain.runner === 'node-test' && plain.declared);
    const paths = detectFromPackage({ scripts: { test: 'node --experimental-strip-types --test "test/**/*.test.ts" test/a.js --test-only' } });
    assert.ok(paths.supported);
    assert.deepEqual(paths.testPaths, ['test/**/*.test.ts', 'test/a.js']);
    assert.equal(reasonOf(detectFromPackage({ scripts: { test: 'node scripts/run-tests.js' } })), 'no-runner-found');
  });
  test('follows npm run, yarn and pnpm references, with a depth limit', () => {
    assert.equal(runnerOf({ scripts: { test: 'npm run test:unit', 'test:unit': 'vitest run' } }), 'vitest');
    assert.equal(runnerOf({ scripts: { test: 'pnpm run lint && yarn unit', lint: 'eslint .', unit: 'jest' } }), 'jest');
    assert.equal(runnerOf({ scripts: { test: 'yarn ava' } }), 'ava');
    assert.equal(reasonOf(detectFromPackage({ scripts: { test: 'npm run a', a: 'npm run b', b: 'npm run c', c: 'npm run d', d: 'jest' } })), 'no-runner-found');
    assert.equal(reasonOf(detectFromPackage({ scripts: { test: 'npm run test' } })), 'no-runner-found');
  });
  test('declared reflects the dependency sections', () => {
    const declared = detectFromPackage({ scripts: { test: 'ava' }, devDependencies: { ava: '^6.0.0' } });
    assert.ok(declared.supported && declared.declared);
    const missing = detectFromPackage({ scripts: { test: 'ava' } });
    assert.ok(missing.supported && !missing.declared);
  });
  test('lockfiles flow into the result', () => {
    const result = detectFromPackage({ scripts: { test: 'jest' } }, ['pnpm-lock.yaml']);
    assert.ok(result.supported);
    assert.equal(result.packageManager, 'pnpm');
    assert.equal(result.lockfile, 'pnpm-lock.yaml');
  });
});

describe('unsupported projects get a typed reason', () => {
  test('no or placeholder test script', () => {
    assert.equal(reasonOf(detectFromPackage({})), 'no-test-script');
    assert.equal(reasonOf(detectFromPackage({ scripts: { test: '  ' } })), 'no-test-script');
    assert.equal(reasonOf(detectFromPackage({ scripts: { test: 'echo "Error: no test specified" && exit 1' } })), 'no-test-script');
  });
  test('an unknown runner is not guessed from dependencies', () => {
    const result = detectFromPackage({ scripts: { test: 'tap' }, devDependencies: { vitest: '1' } });
    assert.equal(reasonOf(result), 'no-runner-found');
  });
  test('two runners', () => {
    const result = detectFromPackage({ scripts: { test: 'jest && vitest run' } });
    assert.equal(reasonOf(result), 'multiple-runners');
  });
  test('package.json that is not an object', () => {
    assert.equal(reasonOf(detectFromPackage([])), 'invalid-package-json');
    assert.equal(reasonOf(detectFromPackage(null)), 'invalid-package-json');
  });
});

describe('detectProject reads the directory', () => {
  const dirs: string[] = [];
  async function project(files: Record<string, string>): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), 'winshift-detect-'));
    dirs.push(dir);
    for (const [name, text] of Object.entries(files)) await writeFile(join(dir, name), text);
    return dir;
  }
  after(async () => {
    for (const dir of dirs) await rm(dir, { recursive: true, force: true });
  });

  test('package.json plus lockfile', async () => {
    const dir = await project({ 'package.json': '\ufeff{"scripts":{"test":"vitest run"}}', 'yarn.lock': '' });
    const result = await detectProject(dir);
    assert.ok(result.supported);
    assert.equal(result.packageManager, 'yarn');
    assert.equal(result.runner, 'vitest');
  });
  test('missing and invalid package.json', async () => {
    assert.equal(reasonOf(await detectProject(await project({}))), 'no-package-json');
    assert.equal(reasonOf(await detectProject(await project({ 'package.json': '{oops' }))), 'invalid-package-json');
  });
});
