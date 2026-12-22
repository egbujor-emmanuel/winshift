/**
 * The install of a patient that ships no lockfile. `--no-package-lock` keeps the Fixer's worktree free of a generated
 * lockfile that `commitWorktree` would commit; the scripts stay off unless `patients.json` opts in, as with `npm ci`.
 * The night and the Witness workflow render the same arguments, so both sides resolve from the registry together.
 */

export function unlockedInstallArgs(installScripts: boolean): string[] {
  return ['install', '--no-package-lock', ...(installScripts ? [] : ['--ignore-scripts']), '--no-audit', '--no-fund'];
}

function hasEntries(value: unknown): boolean {
  return typeof value === 'object' && value !== null && Object.keys(value).length > 0;
}

/** Whether a parsed `package.json` lists dependencies or devDependencies; throws when it is not an object. */
export function hasDependencies(pkg: unknown): boolean {
  if (typeof pkg !== 'object' || pkg === null || Array.isArray(pkg)) throw new TypeError('package.json must hold a JSON object');
  const fields = pkg as { dependencies?: unknown; devDependencies?: unknown };
  return hasEntries(fields.dependencies) || hasEntries(fields.devDependencies);
}
