/** `night.lock` under `.winshift/state/`: two nights never run at once; a lock whose pid is dead is taken over. */
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { errorCode } from '../durable/atomic-file.ts';

export interface LockOptions {
  pid?: number;
  /** Replaceable in tests: is this pid alive? */
  isAlive?: (pid: number) => boolean;
  now?: () => Date;
  /** Replaceable in tests: the pause between two checks of a holder that still answers. */
  sleep?: (ms: number) => Promise<void>;
}

export interface Lock {
  file: string;
  /** The pid of the dead process whose lock was taken over, when there was one. */
  tookOverFrom?: number;
  release(): Promise<void>;
}

export const LOCK_FILE = 'night.lock';
/** A holder that was just killed can answer for a short while (Windows); it gets this long to be gone before it is refused. */
export const LOCK_GRACE_MS = 10_000;
export const LOCK_POLL_MS = 250;

export function pidIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return errorCode(error) === 'EPERM';
  }
}

async function readHolder(file: string): Promise<number | undefined | 'missing'> {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return 'missing';
    throw error;
  }
  try {
    const parsed = JSON.parse(text) as { pid?: unknown };
    return typeof parsed.pid === 'number' && Number.isSafeInteger(parsed.pid) && parsed.pid > 0 ? parsed.pid : undefined;
  } catch {
    return undefined;
  }
}

async function create(file: string, pid: number, now: Date): Promise<boolean> {
  try {
    await writeFile(file, `${JSON.stringify({ pid, startedAt: now.toISOString() })}\n`, { flag: 'wx' });
    return true;
  } catch (error) {
    if (errorCode(error) === 'EEXIST') return false;
    throw error;
  }
}

/** True when the holder still answers after the whole grace period; checks every `LOCK_POLL_MS`. */
async function staysAlive(holder: number, alive: (pid: number) => boolean, sleep: (ms: number) => Promise<void>): Promise<boolean> {
  for (let waited = 0; ; waited += LOCK_POLL_MS) {
    if (!alive(holder)) return false;
    if (waited >= LOCK_GRACE_MS) return true;
    await sleep(LOCK_POLL_MS);
  }
}

/** Take the lock, or throw a message that names the live holder. */
export async function acquireLock(stateDir: string, options: LockOptions = {}): Promise<Lock> {
  const pid = options.pid ?? process.pid;
  const alive = options.isAlive ?? pidIsAlive;
  const sleep = options.sleep ?? ((ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms)));
  const file = join(stateDir, LOCK_FILE);
  await mkdir(stateDir, { recursive: true });
  let tookOverFrom: number | undefined;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (await create(file, pid, options.now?.() ?? new Date())) {
      const release = async (): Promise<void> => {
        if ((await readHolder(file)) === pid) await rm(file, { force: true });
      };
      return { file, release, ...(tookOverFrom === undefined ? {} : { tookOverFrom }) };
    }
    const holder = await readHolder(file);
    if (typeof holder === 'number' && holder !== pid && (await staysAlive(holder, alive, sleep))) {
      throw new Error(`another night is running (pid ${holder}, lock ${file})`);
    }
    if (typeof holder === 'number') tookOverFrom = holder;
    await rm(file, { force: true });
  }
  throw new Error(`cannot take the night lock ${file}`);
}
