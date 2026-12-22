/** One `heartbeat` event every 5 minutes with the current phase, so a silent hang shows in the log. */
import type { RunLog } from '../log/events.ts';

export const HEARTBEAT_MS = 5 * 60_000;

export interface Heartbeat {
  /** Name what the night is doing now; the next heartbeat reports it. */
  phase(name: string): void;
  current(): string;
  stop(): void;
}

export function startHeartbeat(log: RunLog, intervalMs: number = HEARTBEAT_MS): Heartbeat {
  let phase = 'starting';
  const startedAt = Date.now();
  const timer = setInterval(() => {
    try {
      log.event('heartbeat', { phase, uptimeSeconds: Math.round((Date.now() - startedAt) / 1000) });
    } catch {
      // A failing log must not take the night down; the next beat tries again.
    }
  }, intervalMs);
  timer.unref();
  return {
    phase(name) {
      phase = name;
    },
    current: () => phase,
    stop() {
      clearInterval(timer);
    },
  };
}
