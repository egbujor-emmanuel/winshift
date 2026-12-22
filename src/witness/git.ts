/** `git` through `execFile` with an argument array and an absolute path. The token reaches git through its environment, never its arguments. */
import { execFile } from 'node:child_process';
import { gitBinary } from './git-binary.ts';
import { GitError } from './git-error.ts';

export { GitError };

export interface GitOptions {
  cwd: string;
  env?: NodeJS.ProcessEnv;
  /** Used only to redact it from messages. */
  token?: string;
  timeoutMs?: number;
}

/** Credentials of our own that git (and the helpers it runs) must not inherit. */
const WITHHELD = ['GITHUB_TOKEN', 'GH_TOKEN', 'GITHUB_PAT'];

/** The environment git gets: no prompts, none of our own GitHub tokens. */
export function gitEnvironment(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: '0', ...extra };
  for (const name of WITHHELD) delete env[name];
  return env;
}

/** Environment that sends the token as an HTTP header to github.com only. */
export function tokenEnvironment(token: string | undefined, url: string): NodeJS.ProcessEnv {
  if (token === undefined || !url.startsWith('https://github.com/')) return {};
  const header = `Authorization: basic ${Buffer.from(`x-access-token:${token}`).toString('base64')}`;
  return { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'http.https://github.com/.extraheader', GIT_CONFIG_VALUE_0: header };
}

/** Run `git <args>` and return trimmed stdout; a non-zero exit is a `GitError`. */
export function git(args: readonly string[], options: GitOptions): Promise<string> {
  return new Promise((resolve, reject) => {
    let file: string;
    try {
      file = gitBinary();
    } catch (error) {
      return reject(error);
    }
    execFile(file, [...args], { cwd: options.cwd, env: gitEnvironment(options.env), windowsHide: true, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, timeout: options.timeoutMs ?? 300_000 }, (error, stdout, stderr) => {
      if (error === null) return resolve(stdout.trim());
      const detail = `git ${args[0] ?? ''} failed: ${(stderr || error.message).trim().slice(-500)}`;
      reject(new GitError(options.token === undefined ? detail : detail.replaceAll(options.token, '***')));
    });
  });
}
