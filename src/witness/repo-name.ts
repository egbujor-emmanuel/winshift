/** `owner/repo` names, validated before they go into a URL or a branch name. */

const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const REPO = /^[A-Za-z0-9._-]{1,100}$/;

export interface RepoName {
  owner: string;
  repo: string;
  fullName: string;
}

export function parseRepoName(name: unknown): RepoName {
  if (typeof name !== 'string') throw new TypeError('repository name must be a string like owner/repo');
  const parts = name.split('/');
  const [owner, repo] = parts;
  if (parts.length !== 2 || owner === undefined || repo === undefined || !OWNER.test(owner) || !REPO.test(repo) || repo === '.' || repo === '..') {
    throw new TypeError(`invalid repository name ${JSON.stringify(name)}: expected owner/repo`);
  }
  return { owner, repo, fullName: `${owner}/${repo}` };
}

export function isFullSha(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{40}$/.test(value);
}
