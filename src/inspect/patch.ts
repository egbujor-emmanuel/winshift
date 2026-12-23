/** The diff of a fix branch against the patient commit, as facts per file: status, old path, added and removed lines. */
import { git } from '../witness/git.ts';

export type PatchStatus = 'A' | 'M' | 'D' | 'R';

export interface FilePatch {
  /** The path after the change, forward slashes. */
  path: string;
  status: PatchStatus;
  /** For a rename: the path before it. */
  oldPath?: string;
  added: string[];
  removed: string[];
  /** The line number (in the new file) of each entry of `added`, when known. */
  addedAt?: number[];
  /** For a `package.json`: the runner keys (`jest`, `ava`, `mocha`, `c8`, `nyc`) whose value differs from the patient's. */
  runnerKeys?: string[];
}

function pathFromHeader(line: string): string {
  const at = line.lastIndexOf(' b/');
  return at === -1 ? line.slice('diff --git '.length) : line.slice(at + 3);
}

function readHeader(file: FilePatch, line: string): void {
  if (line.startsWith('new file mode')) file.status = 'A';
  else if (line.startsWith('deleted file mode')) file.status = 'D';
  else if (line.startsWith('rename from ')) Object.assign(file, { status: 'R', oldPath: line.slice('rename from '.length) });
  else if (line.startsWith('rename to ')) file.path = line.slice('rename to '.length);
  else if (line.startsWith('--- a/') && file.status === 'D') file.path = line.slice('--- a/'.length);
  else if (line.startsWith('+++ b/')) file.path = line.slice('+++ b/'.length);
}

/** Parse `git diff --unified=0` output. Text before the first `diff --git` is ignored. */
export function parsePatch(text: string): FilePatch[] {
  const files: FilePatch[] = [];
  let current: FilePatch | undefined;
  let inHunk = false;
  let newLine = 0;
  for (const raw of text.split('\n')) {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    if (line.startsWith('diff --git ')) {
      current = { path: pathFromHeader(line), status: 'M', added: [], removed: [], addedAt: [] };
      files.push(current);
      inHunk = false;
    } else if (current === undefined) continue;
    else if (line.startsWith('@@')) {
      inHunk = true;
      newLine = Number(/\+(\d+)/.exec(line)?.[1] ?? 0);
    } else if (!inHunk) readHeader(current, line);
    else if (line.startsWith('+')) {
      current.added.push(line.slice(1));
      current.addedAt?.push(newLine++);
    }
    else if (line.startsWith('-')) current.removed.push(line.slice(1));
  }
  return files;
}

/** The raw diff from the patient commit to the worktree's HEAD, renames detected, no context lines. */
export function diffAgainst(worktreeDir: string, sha: string): Promise<string> {
  return git(['-c', 'core.quotepath=false', 'diff', '--no-color', '--no-ext-diff', '-M', '--unified=0', sha, 'HEAD'], { cwd: worktreeDir });
}
