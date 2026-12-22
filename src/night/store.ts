/** A patient's step results on disk (`state/patients/<date>/<repo>/<name>.json`), written atomically. */
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { errorCode, writeJsonAtomic } from '../durable/atomic-file.ts';

export interface Store {
  dir: string;
  read<T>(name: string): Promise<T | undefined>;
  write(name: string, value: unknown): Promise<void>;
  file(name: string): string;
}

const NAME = /^[A-Za-z0-9._-]+$/;

export function createStore(dir: string): Store {
  const file = (name: string): string => {
    if (!NAME.test(name)) throw new Error(`invalid store name ${JSON.stringify(name)}`);
    return join(dir, `${name}.json`);
  };
  return {
    dir,
    file,
    async read<T>(name: string): Promise<T | undefined> {
      try {
        return JSON.parse(await readFile(file(name), 'utf8')) as T;
      } catch (error) {
        // A torn or missing file means the step did not finish: it runs again.
        if (errorCode(error) === 'ENOENT' || error instanceof SyntaxError) return undefined;
        throw error;
      }
    },
    async write(name: string, value: unknown): Promise<void> {
      await mkdir(dir, { recursive: true });
      await writeJsonAtomic(file(name), value);
    },
  };
}
