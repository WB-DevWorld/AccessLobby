import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import http from 'node:http';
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
