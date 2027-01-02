import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import http from 'node:http';
import net from 'node:net';
import test from 'node:test';

const program = `const http = require('node:http');
const server = http.createServer((_, response) => { process.send('busy'); setTimeout(() => response.end('saved'), 600); });
server.keepAliveTimeout = 95_000;
process.on('SIGTERM', () => server.close(() => process.exit(0)));
server.listen(0, '127.0.0.1', () => process.send(server.address().port));`;

test('a server told to stop gives its last answer and then does not wait for the idle connection', { skip: process.platform === 'win32' }, async t => {
  const child = spawn(process.execPath, ['--import', fileURLToPath(new URL('../idle-connections.mjs', import.meta.url)), '-e', program],
    { stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
  t.after(() => child.kill('SIGKILL'));
  const [port] = await once(child, 'message');
  const agent = new http.Agent({ keepAlive: true });
  t.after(() => agent.destroy());
  const answer = new Promise((resolve, reject) => {
    http.get({ port, host: '127.0.0.1', agent }, response => {
      let body = '';
      response.on('data', part => { body += part; }).on('end', () => resolve(body));
    }).on('error', reject);
  });
  await once(child, 'message');
  const stopped = once(child, 'exit', { signal: AbortSignal.timeout(8000) });
  child.kill('SIGTERM');
  assert.equal(await answer, 'saved');
  assert.deepEqual(await stopped, [0, null]);
});

// Browsers and proxies open connections ahead of time. Node never ends one that has sent nothing.
test('a connection that never asked for anything does not hold up the stop, and a busy one still gets its answer', { skip: process.platform === 'win32' }, async t => {
  const child = spawn(process.execPath, ['--import', fileURLToPath(new URL('../idle-connections.mjs', import.meta.url)), '-e', program.replace('600', '1500')],
    { stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
  t.after(() => child.kill('SIGKILL'));
  const [port] = await once(child, 'message');
  const silent = net.connect(port, '127.0.0.1');
  silent.on('error', () => { /* cut off by the server, as intended */ });
  t.after(() => silent.destroy());
  await once(silent, 'connect');
  const answer = fetch(`http://127.0.0.1:${port}`).then(response => response.text());
  await once(child, 'message');
  const stopped = once(child, 'exit', { signal: AbortSignal.timeout(8000) });
  child.kill('SIGTERM');
  assert.equal(await answer, 'saved');
  assert.deepEqual(await stopped, [0, null]);
});
