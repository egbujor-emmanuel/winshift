/** Open the board in the default browser. Windows only: `cmd /c start "" <url>` through an argument array. */
import { execFile } from 'node:child_process';
import { join } from 'node:path';

const LOCAL_URL = /^http:\/\/127\.0\.0\.1:\d{1,5}\/$/;

export type Exec = (file: string, args: string[], options: { windowsHide: boolean }, callback: () => void) => unknown;

/** True when a browser was asked to open; false on another platform. Only the address of our own server is accepted. */
export function openBrowser(url: string, platform: string = process.platform, exec: Exec = execFile): boolean {
  if (!LOCAL_URL.test(url)) throw new Error(`refusing to open ${JSON.stringify(url)}: not the local board address`);
  if (platform !== 'win32') return false;
  const cmd = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'cmd.exe');
  exec(cmd, ['/c', 'start', '', url], { windowsHide: true }, () => undefined);
  return true;
}
