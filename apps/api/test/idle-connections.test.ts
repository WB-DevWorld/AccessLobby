import assert from 'node:assert/strict';
import { once } from 'node:events';
import { Agent, createServer, get } from 'node:http';
import { connect, type AddressInfo } from 'node:net';
import test from 'node:test';
import { keepIdleConnections } from '../src/idle-connections.js';

test('idle connections outlive the proxy, and stop holding the API up once it is told to stop', async t => {
  let arrived!: () => void;
  const busy = new Promise<void>(resolve => { arrived = resolve; });
  const server = createServer((_, response) => { arrived(); setTimeout(() => response.end('saved'), 400); });
  const before = process.listeners('SIGTERM');
  const beforeInt = process.listeners('SIGINT');
  keepIdleConnections(server);
  t.after(() => {
    for (const listener of process.listeners('SIGTERM')) if (!before.includes(listener)) process.off('SIGTERM', listener);
    for (const listener of process.listeners('SIGINT')) if (!beforeInt.includes(listener)) process.off('SIGINT', listener);
  });
  assert.ok(server.keepAliveTimeout > 90_000);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  // Opened ahead of time and never used: Node alone would wait for it.
  const silent = connect((server.address() as AddressInfo).port, '127.0.0.1');
  silent.on('error', () => { /* cut off by the server, as intended */ });
  t.after(() => silent.destroy());
  await once(silent, 'connect');
  const agent = new Agent({ keepAlive: true });
  t.after(() => agent.destroy());
  const answer = new Promise<number | undefined>((resolve, reject) => {
    get({ port: (server.address() as AddressInfo).port, host: '127.0.0.1', agent }, response => {
      response.resume().on('end', () => resolve(response.statusCode));
    }).on('error', reject);
  });
  await busy;
  const closed = once(server, 'close', { signal: AbortSignal.timeout(8000) });
  process.emit('SIGTERM');
  server.close();
  assert.equal(await answer, 200);
  await closed;
});
