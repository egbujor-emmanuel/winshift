import { mkdir, open, rename } from 'node:fs/promises';
import { dirname } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

// Antivirus scanners and indexers briefly lock freshly written files on Windows.
const LOCK_CODES: ReadonlySet<string> = new Set(['EPERM', 'EBUSY', 'EACCES']);

export interface AtomicWriteOptions {
  /** Rename retries after the first failed attempt. Default 5. */
  retries?: number;
  /** Backoff before retry n is `backoffMs * n`. Default 20. */
  backoffMs?: number;
  /** Replaceable in tests. */
  rename?: (from: string, to: string) => Promise<void>;
  /** Replaceable in tests. */
  sleep?: (ms: number) => Promise<void>;
}

export function errorCode(error: unknown): string | undefined {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const { code } = error as { code: unknown };
    return typeof code === 'string' ? code : undefined;
  }
  return undefined;
}

async function renameWithRetry(from: string, to: string, options: AtomicWriteOptions): Promise<void> {
  const retries = options.retries ?? 5;
  const backoffMs = options.backoffMs ?? 20;
  const doRename = options.rename ?? rename;
  const sleep = options.sleep ?? ((ms: number) => delay(ms));
  for (let attempt = 0; ; attempt += 1) {
    try {
      await doRename(from, to);
      return;
    } catch (error) {
      const code = errorCode(error);
      if (attempt >= retries || code === undefined || !LOCK_CODES.has(code)) {
        throw error;
      }
      await sleep(backoffMs * (attempt + 1));
    }
  }
}

/** Write `<path>.tmp`, flush it to disk, then rename it over `path`. A kill leaves the old file whole. */
export async function writeFileAtomic(path: string, data: string, options: AtomicWriteOptions = {}): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.tmp`;
  const handle = await open(tmp, 'w');
  try {
    await handle.writeFile(data, 'utf8');
    await handle.sync();
  } finally {
    await handle.close();
  }
  await renameWithRetry(tmp, path, options);
}

export async function writeJsonAtomic(path: string, value: unknown, options: AtomicWriteOptions = {}): Promise<void> {
  await writeFileAtomic(path, `${JSON.stringify(value)}\n`, options);
}
