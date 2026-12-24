import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import test from 'node:test';
import { listenOnClaimedPort } from './claimed-port.mjs';

const holdPort = async port => {
  const server = createServer(); server.listen(port, '127.0.0.1'); await once(server, 'listening'); return server;
};

test('parallel port claims stay listening on distinct ports', async () => {
  const claim = () => listenOnClaimedPort(async port => {
    const server = createServer((request, response) => { response.end(String(port)); });
    server.listen(port, '127.0.0.1');
    await once(server, 'listening');
    return server;
  });
  for (let round = 0; round < 20; round++) {
    const [first, second] = await Promise.all([claim(), claim()]);
    try {
      assert.notEqual(first.address().port, second.address().port);
      assert.equal(await (await fetch(`http://127.0.0.1:${first.address().port}`)).text(), String(first.address().port));
      assert.equal(await (await fetch(`http://127.0.0.1:${second.address().port}`)).text(), String(second.address().port));
    } finally {
      await Promise.all([first, second].map(server => new Promise(resolve => server.close(resolve))));
    }
  }
});

test('a port that another program takes first is given up for a new one', async () => {
  const tried = [];
  let holder;
  try {
    const port = await listenOnClaimedPort(async candidate => {
      tried.push(candidate);
      if (tried.length === 1) holder = await holdPort(candidate);
      const server = createServer();
      server.listen(candidate, '127.0.0.1');
      await once(server, 'listening');
      await new Promise(resolve => server.close(resolve));
      return candidate;
    });
    assert.equal(tried.length, 2);
    assert.equal(port, tried[1]);
    assert.notEqual(tried[0], tried[1]);
  } finally { await new Promise(resolve => holder.close(resolve)); }
});

test('any other start failure is reported at once', async () => {
  let tries = 0;
  await assert.rejects(listenOnClaimedPort(async () => { tries++; throw new Error('broken configuration'); }), /broken configuration/);
  assert.equal(tries, 1);
});
