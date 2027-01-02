// Loaded before the website's server (Dockerfile). Idle connections stay open for 95 seconds
// (KEEP_ALIVE_TIMEOUT), so the proxy never sends a form into one that was just closed. A connection
// that is busy when the server is told to stop would then stay open that long after its answer.
// From the stop signal on, each one closes as soon as its answer is out. One that was opened ahead of
// time and never sent anything gets a second more; Node alone would wait for it.
import http from 'node:http';

const servers = new Set(), sockets = new Set();
const listen = http.Server.prototype.listen;
http.Server.prototype.listen = function (...args) {
  if (!servers.has(this)) {
    servers.add(this);
    this.on('connection', socket => { sockets.add(socket); socket.once('close', () => sockets.delete(socket)); });
  }
  return listen.apply(this, args);
};

for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => {
    for (const server of servers) {
      server.keepAliveTimeout = 1;
      server.keepAliveTimeoutBuffer = 0;
    }
    setTimeout(() => { for (const socket of sockets) if (socket.bytesRead === 0) socket.destroy(); }, 1000).unref();
    // Next.js ends the program itself. While it is still starting, nobody else would.
    if (process.listenerCount(signal) === 1) process.exit(0);
  });
}
