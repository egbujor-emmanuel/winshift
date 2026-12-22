import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { resolveManager } from '../../src/night/manager-binary.ts';

const NODE = join(import.meta.dirname, 'fake-node', 'node.exe');
const modules = (...parts: string[]) => join(import.meta.dirname, 'fake-node', 'node_modules', ...parts);
const only = (...present: string[]) => (path: string) => present.includes(path);

describe('resolveManager', () => {
  test('npm, pnpm and yarn run as a JS entry point under Node', () => {
    const npm = modules('npm', 'bin', 'npm-cli.js');
    assert.deepEqual(resolveManager('npm', { nodePath: NODE, exists: only(npm) }), { file: NODE, prefix: [npm] });
    const pnpm = modules('pnpm', 'bin', 'pnpm.cjs');
    assert.deepEqual(resolveManager('pnpm', { nodePath: NODE, exists: only(pnpm) }), { file: NODE, prefix: [pnpm] });
    const yarn = modules('yarn', 'bin', 'yarn.js');
    assert.deepEqual(resolveManager('yarn', { nodePath: NODE, exists: only(yarn) }), { file: NODE, prefix: [yarn] });
  });

  test('Corepack\'s folder is the fallback, and the lib layout is searched too', () => {
    const corepack = modules('corepack', 'dist', 'pnpm.js');
    assert.deepEqual(resolveManager('pnpm', { nodePath: NODE, exists: only(corepack) }).prefix, [corepack]);
    const lib = join(import.meta.dirname, 'fake-node', '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js');
    assert.deepEqual(resolveManager('npm', { nodePath: NODE, exists: only(lib) }).prefix, [lib]);
  });

  test('a missing manager fails naming it, and PATH is never looked at', () => {
    const asked: string[] = [];
    const exists = (path: string) => (asked.push(path), false);
    assert.throws(() => resolveManager('yarn', { nodePath: NODE, exists, env: { PATH: 'C:\\planted' } }), /yarn was not found.*PATH is not searched/);
    assert.throws(() => resolveManager('pnpm', { nodePath: NODE, exists }), /pnpm was not found/);
    assert.ok(asked.every((path) => !path.includes('planted')));
  });

  test('bun lives in BUN_INSTALL or ~/.bun, by absolute path', () => {
    const home = join(import.meta.dirname, 'home');
    const bun = join(home, '.bun', 'bin', 'bun.exe');
    assert.deepEqual(resolveManager('bun', { home, platform: 'win32', env: {}, exists: only(bun) }), { file: bun, prefix: [] });
    const custom = join(import.meta.dirname, 'bun-root');
    const configured = join(custom, 'bin', 'bun');
    assert.equal(resolveManager('bun', { home, platform: 'linux', env: { BUN_INSTALL: custom }, exists: only(configured) }).file, configured);
    assert.throws(() => resolveManager('bun', { home, platform: 'linux', env: { BUN_INSTALL: 'relative' }, exists: () => false }), /bun was not found.*PATH is not searched/);
  });
});
