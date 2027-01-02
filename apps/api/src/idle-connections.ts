import type { Server } from 'node:http';
import type { Socket } from 'node:net';

/**
 * Keeps an idle connection longer than Traefik does (90 seconds), so that no request is sent into one
 * we just closed. A connection that is busy when the stop signal comes would then stay open that long
 * after its answer, and hold up the stop. From the signal on, each closes as soon as its answer is out.
 * One that was opened ahead of time and never sent anything gets a second more; Node alone would wait for it.
 */
export function keepIdleConnections(server: Server): void {
  server.keepAliveTimeout = 95_000;
  const sockets = new Set<Socket>();
  server.on('connection', (socket: Socket) => { sockets.add(socket); socket.once('close', () => sockets.delete(socket)); });
  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.once(signal, () => {
      server.keepAliveTimeout = 1;
      server.keepAliveTimeoutBuffer = 0;
      setTimeout(() => { for (const socket of sockets) if (socket.bytesRead === 0) socket.destroy(); }, 1000).unref();
    });
  }
}
