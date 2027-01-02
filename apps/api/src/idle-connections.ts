import type { Server } from 'node:http';

/**
 * Keeps an idle connection longer than Traefik does (90 seconds), so that no request is sent into one
 * we just closed. A connection that is busy when the stop signal comes would then stay open that long
 * after its answer, and hold up the stop. From the signal on, each closes as soon as its answer is out.
 */
export function keepIdleConnections(server: Server): void {
  server.keepAliveTimeout = 95_000;
  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.once(signal, () => {
      server.keepAliveTimeout = 1;
      server.keepAliveTimeoutBuffer = 0;
    });
  }
}
