import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { AccountResolutionError, resolveAccountSession } from '../lib/account-landing';
import { recordSharedSessionEnd } from '../lib/shared-logout';

/** Actual HTTP307 controls: replacement responses outside the configured API
 * never establish identity or acknowledge a browser-session ending. */
test('private identity and shared-ending requests refuse redirects before reaching another origin', async t => {
  const person = { id: '11111111-1111-4111-8111-111111111111', status: 'active' };
  let foreignRequests = 0;
  const foreign = createServer(async (request, response) => {
    foreignRequests++;
    for await (const _ of request) { /* Drain this owned request only. */ }
    const value = request.url === '/v1/me' ? { contract: 'accesslobby.identity.v0.1', person } :
      request.url === '/v1/contexts' ? { person, contexts: [{ type: 'personal' }], invitations: [] } :
      { contract: 'accesslobby.browser-session.v0.1', ended: true };
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify(value));
  });
  foreign.listen(0, '127.0.0.1'); await once(foreign, 'listening');
  const target = 'http://127.0.0.1:' + (foreign.address() as { port: number }).port;
  const api = createServer((request, response) => {
    response.writeHead(307, { location: target + request.url });
    response.end();
  });
  api.listen(0, '127.0.0.1'); await once(api, 'listening');
  const apiOrigin = 'http://127.0.0.1:' + (api.address() as { port: number }).port;
  try {
    await t.test('identity/context redirects cannot substitute an account-resolution response', async () => {
      await assert.rejects(resolveAccountSession('owned-redirect-bearer', Math.floor(Date.now() / 1000) + 300, apiOrigin),
        AccountResolutionError);
      assert.equal(foreignRequests, 0);
    });
    foreignRequests = 0;
    await t.test('a redirected acknowledgement cannot record shared-session ending', async () => {
      await assert.rejects(recordSharedSessionEnd('owned-redirect-bearer', apiOrigin));
      assert.equal(foreignRequests, 0);
    });
  } finally {
    await Promise.all([api, foreign].map(server => new Promise<void>(resolve => server.close(() => resolve()))));
  }
});
