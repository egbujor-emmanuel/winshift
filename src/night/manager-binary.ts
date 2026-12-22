/**
 * Where a package manager is, without searching PATH. npm, pnpm and yarn run as a JS entry point under this Node
 * (a `.cmd` shim cannot be spawned without a shell, and `execFile` refuses one on Node 20 and later); the entry point
 * is looked for next to Node and in Corepack's folder. bun is a native program: `$BUN_INSTALL/bin` or `~/.bun/bin`.
 */
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import type { PackageManager } from '../intake/types.ts';

export interface ManagerLookup {
  nodePath?: string;
  env?: NodeJS.ProcessEnv;
  platform?: string;
  home?: string;
  exists?: (path: string) => boolean;
}

/** The program to run and the arguments that come before the install arguments. */
export interface Launch {
  file: string;
  prefix: string[];
}

/** Entry points under a `node_modules` folder, best first. */
const ENTRIES: Record<Exclude<PackageManager, 'bun'>, readonly (readonly string[])[]> = {
  npm: [['npm', 'bin', 'npm-cli.js']],
  pnpm: [['pnpm', 'bin', 'pnpm.cjs'], ['corepack', 'dist', 'pnpm.js']],
  yarn: [['yarn', 'bin', 'yarn.js'], ['corepack', 'dist', 'yarn.js']],
};

function resolveBun(lookup: ManagerLookup): Launch {
  const env = lookup.env ?? process.env;
  const configured = env.BUN_INSTALL;
  const root = configured !== undefined && isAbsolute(configured) ? configured : join(lookup.home ?? homedir(), '.bun');
  const file = join(root, 'bin', (lookup.platform ?? process.platform) === 'win32' ? 'bun.exe' : 'bun');
  if (!(lookup.exists ?? existsSync)(file)) throw new Error(`bun was not found at ${file} and PATH is not searched: install it there or set BUN_INSTALL`);
  return { file, prefix: [] };
}

/** The launch of `manager`; throws a message naming the manager when it is not in a fixed place. */
export function resolveManager(manager: PackageManager, lookup: ManagerLookup = {}): Launch {
  if (manager === 'bun') return resolveBun(lookup);
  const nodePath = lookup.nodePath ?? process.execPath;
  const exists = lookup.exists ?? existsSync;
  const root = dirname(nodePath);
  const folders = [join(root, 'node_modules'), join(root, '..', 'lib', 'node_modules')];
  for (const entry of ENTRIES[manager]) {
    for (const folder of folders) {
      const candidate = join(folder, ...entry);
      if (exists(candidate)) return { file: nodePath, prefix: [candidate] };
    }
  }
  throw new Error(`${manager} was not found next to Node or in Corepack's folder (${folders.join(', ')}), and PATH is not searched: install ${manager} there or run \`corepack enable\``);
}
