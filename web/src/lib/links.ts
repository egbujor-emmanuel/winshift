const GITHUB = 'https://github.com/';

/** Event text comes from other people's repos: a link is made only for a URL on github.com. */
export function githubUrl(url: unknown): string | undefined {
  return typeof url === 'string' && url.startsWith(GITHUB) ? url : undefined;
}

/** The Actions run of a fork's witness branch, when the fork is known. */
export function runUrl(fork: string | undefined, runId: number | null): string | undefined {
  if (fork === undefined || runId === null || !/^[\w.-]+\/[\w.-]+$/.test(fork)) return undefined;
  return `${GITHUB}${fork}/actions/runs/${runId}`;
}
