/**
 * Where the Tirion binary is: `WINSHIFT_TIRION`, else `%LOCALAPPDATA%\Programs\tirion\tirion.exe` on Windows.
 * Absolute paths only, and the file must exist: a relative name would be looked up on PATH.
 */
import { stat } from 'node:fs/promises';
import { extname, isAbsolute, join } from 'node:path';

export type Binary = { ok: true; path: string } | { ok: false; detail: string };

const SCRIPT_EXTENSIONS = new Set(['.js', '.mjs', '.cjs', '.ts', '.mts']);

export function defaultBinaryPath(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string | undefined {
  const local = env.LOCALAPPDATA;
  if (platform !== 'win32' || local === undefined || local === '') return undefined;
  return join(local, 'Programs', 'tirion', 'tirion.exe');
}

export async function resolveTirionBinary(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): Promise<Binary> {
  const configured = env.WINSHIFT_TIRION;
  const path = configured !== undefined && configured !== '' ? configured : defaultBinaryPath(env, platform);
  if (path === undefined) return { ok: false, detail: 'no Tirion binary: set WINSHIFT_TIRION to its absolute path' };
  if (!isAbsolute(path)) return { ok: false, detail: `the Tirion path must be absolute, got ${JSON.stringify(path)}` };
  try {
    if (!(await stat(path)).isFile()) return { ok: false, detail: `the Tirion path is not a file: ${path}` };
  } catch {
    return { ok: false, detail: `the Tirion binary does not exist: ${path}` };
  }
  return { ok: true, path };
}

/** A script (the fake Tirion of the tests) runs under this Node; anything else is run as the program itself. */
export function launchSpec(binary: string): { file: string; prefix: string[] } {
  return SCRIPT_EXTENSIONS.has(extname(binary).toLowerCase()) ? { file: process.execPath, prefix: [binary] } : { file: binary, prefix: [] };
}
