/** Real local git repositories for tests: a patient clone and a bare repository that plays the fork. */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { git } from '../../src/witness/git.ts';

export interface TestRepos {
  patient: string;
  remote: string;
  sha: string;
  cleanup(): Promise<void>;
}

const IDENTITY = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.test', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.test' };

export async function commitFile(dir: string, name: string, text: string): Promise<string> {
  await mkdir(dirname(join(dir, name)), { recursive: true });
  await writeFile(join(dir, name), text);
  await git(['add', '--', name], { cwd: dir });
  await git(['-c', 'commit.gpgsign=false', 'commit', '-q', '-m', `add ${name}`], { cwd: dir, env: IDENTITY });
  return git(['rev-parse', 'HEAD'], { cwd: dir });
}

export async function makeRepos(): Promise<TestRepos> {
  const root = await mkdtemp(join(tmpdir(), 'winshift-repos-'));
  const patient = join(root, 'patient');
  const remote = join(root, 'fork.git');
  await mkdir(patient);
  await mkdir(remote);
  await git(['init', '-q'], { cwd: patient });
  await git(['init', '-q', '--bare'], { cwd: remote });
  const sha = await commitFile(patient, 'package.json', '{"scripts":{"test":"node --test"}}\n');
  return { patient, remote, sha, cleanup: () => rm(root, { recursive: true, force: true }) };
}
