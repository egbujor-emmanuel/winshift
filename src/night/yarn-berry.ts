/**
 * Yarn 2+ (berry) runs through the repository's own checked-in release (`.yarnrc.yml`: `yarnPath`), as
 * `process.execPath <abs yarnPath> ...`. The path comes from the patient's repository, so it must stay inside it, be
 * a real `.cjs` or `.js` file, and is checked again after symlinks are resolved.
 */
import { realpath, stat } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { packageDirProblem } from '../intake/package-dir.ts';
import { readBerry } from '../intake/yarnrc.ts';

export interface YarnSetup {
  berry: boolean;
  /** The repo's Yarn release, relative to the repository with forward slashes; set only when `.yarnrc.yml` names one. */
  yarnPath?: string;
}

function inside(parent: string, child: string): boolean {
  const path = relative(parent, child);
  return path !== '' && !path.startsWith(`..${sep}`) && path !== '..' && !isAbsolute(path);
}

/** The absolute, checked path of `yarnPath` in `repoDir`; throws a message that names the problem. */
export async function resolveYarnPath(repoDir: string, yarnPath: string): Promise<string> {
  const root = resolve(repoDir);
  const absolute = resolve(root, yarnPath);
  if (!inside(root, absolute)) throw new Error(`.yarnrc.yml yarnPath ${JSON.stringify(yarnPath)} leaves the repository`);
  if (!/\.(?:cjs|js)$/.test(absolute)) throw new Error(`.yarnrc.yml yarnPath ${JSON.stringify(yarnPath)} must be a .cjs or .js file`);
  let real: string;
  try {
    if (!(await stat(absolute)).isFile()) throw new Error('not a file');
    real = await realpath(absolute);
  } catch {
    throw new Error(`.yarnrc.yml yarnPath ${JSON.stringify(yarnPath)} is not an existing file in the repository`);
  }
  if (!inside(await realpath(root), real)) throw new Error(`.yarnrc.yml yarnPath ${JSON.stringify(yarnPath)} leaves the repository through a link`);
  return absolute;
}

/** Whether the repository uses Yarn 2+, and its `yarnPath` as a validated repository-relative POSIX path. */
export async function detectYarn(repoDir: string): Promise<YarnSetup> {
  const { berry, rc } = await readBerry(repoDir);
  if (rc.yarnPath === undefined) return { berry };
  const absolute = await resolveYarnPath(repoDir, rc.yarnPath);
  const posix = relative(resolve(repoDir), absolute).split(sep).join('/');
  const problem = packageDirProblem(posix);
  if (problem !== undefined) throw new Error(`.yarnrc.yml yarnPath ${JSON.stringify(rc.yarnPath)} ${problem}`);
  return { berry, yarnPath: posix };
}
