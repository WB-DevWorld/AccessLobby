import { createServer } from 'node:http';
import { once } from 'node:events';
import { open, stat, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const lockPath = join(tmpdir(), 'accesslobby-reference-consumer-port.lock');

async function acquire() {
  for (;;) {
    try { return await open(lockPath, 'wx'); }
    catch (error) {
      if (error.code !== 'EEXIST') throw error;
      try {
        const info = await stat(lockPath);
        if (Date.now() - info.mtimeMs > 30000) await unlink(lockPath);
      } catch { /* another claim owns or removed the lock */ }
      await delay(15);
    }
  }
}

const ephemeralPort = async () => {
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
};

// Hold the lock from the moment the ephemeral port is released until the caller is listening on it.
// The lock covers only these fixtures: any other program or connection can still take the port first,
// so an attempt that fails with EADDRINUSE is repeated on a new port. Every other failure is final.
export async function listenOnClaimedPort(launch, attempts = 5) {
  const handle = await acquire();
  try {
    for (let attempt = 1; ; attempt++) {
      try { return await launch(await ephemeralPort()); }
      catch (error) { if (attempt >= attempts || !`${error?.message}`.includes('EADDRINUSE')) throw error; }
    }
  } finally {
    await handle.close();
    await unlink(lockPath);
  }
}

// Wait until a started app answers. If it does not, stop it and report what it printed.
export async function untilLive(app, origin, output) {
  const closed = once(app, 'close');
  for (let attempt = 0; attempt < 60 && app.exitCode === null && app.signalCode === null; attempt++) {
    try { if ((await fetch(`${origin}/health/live`, { signal: AbortSignal.timeout(2000) })).ok && app.exitCode === null) return app; } catch { /* startup */ }
    await delay(50);
  }
  const exited = app.exitCode !== null;
  app.kill();
  await closed;
  throw new Error(`Reference consumer ${exited ? 'exited before it was ready' : 'did not start'}\n${output()}`);
}
