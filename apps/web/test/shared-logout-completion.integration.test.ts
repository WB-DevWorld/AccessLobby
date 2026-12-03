import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { NextRequest } from 'next/server';
import { POST } from '../app/auth/logout/route';
import { sealUntil } from '../lib/oidc';
import { webSessionPayload } from '../lib/session-receipt';

/** Actual logout handler and HTTP marker/discovery; no real IAM or account. */
test('shared logout requires a completed marker reply before handing off to the issuer', async t => {
  const names = ['WEB_BASE_URL', 'OIDC_ISSUER', 'OIDC_CLIENT_ID', 'SESSION_SECRET', 'API_INTERNAL_URL'] as const;
  const previous = Object.fromEntries(names.map(name => [name, process.env[name]]));
  let origin = '', markerStatus = 200, markerCalls = 0, issuerLogoutCalls = 0;
  const server = createServer(async (request, response) => {
    const path = new URL(request.url!, origin).pathname;
    const send = (status: number, value: unknown) => {
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(JSON.stringify(value));
    };
    if (path === '/realms/owned/.well-known/openid-configuration') return send(200, {
      issuer: origin + '/realms/owned', authorization_endpoint: origin + '/authorize',
      token_endpoint: origin + '/token', jwks_uri: origin + '/jwks', end_session_endpoint: origin + '/logout',
    });
    if (path === '/v1/session/end') {
      markerCalls++;
      assert.equal(request.method, 'POST');
      assert.equal(request.headers.authorization, 'Bearer owned-server-only-token');
      let body = ''; for await (const chunk of request) body += chunk;
      assert.equal(body, '');
      return send(markerStatus, { contract: 'accesslobby.browser-session.v0.1', ended: true });
    }
    if (path === '/logout') issuerLogoutCalls++;
    send(404, {});
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  process.env.WEB_BASE_URL = 'http://localhost:3000';
  process.env.OIDC_ISSUER = origin + '/realms/owned'; process.env.OIDC_CLIENT_ID = 'accesslobby-web';
  process.env.SESSION_SECRET = Buffer.alloc(32, 21).toString('base64url'); process.env.API_INTERNAL_URL = origin;
  try {
    const cookie = await sealUntil(webSessionPayload('owned-server-only-token'), Math.floor(Date.now() / 1000) + 300);
    const invoke = () => POST(new NextRequest('http://localhost:3000/auth/logout', {
      method: 'POST', headers: { origin: 'http://localhost:3000', 'content-type': 'application/x-www-form-urlencoded',
        cookie: `al-session=${cookie}` }, body: 'scope=all',
    }));
    for (const status of [202, 206, 201]) {
      await t.test(`HTTP${status} does not acknowledge completed shared logout or retry the marker`, async () => {
        markerStatus = status; const before = markerCalls;
        const response = await invoke();
        assert.equal(response.status, 303);
        assert.equal(response.headers.get('location'), 'http://localhost:3000/?error=shared_logout_unavailable');
        assert.equal(markerCalls, before + 1, 'An uncertain/incomplete acknowledgement is not resubmitted');
        assert.match(response.headers.get('set-cookie') ?? '', /al-session=;/);
      });
    }
    for (const status of [200, 404]) {
      await t.test(`completed200 and absent-only legacy404 compatibility remain usable (${status})`, async () => {
        markerStatus = status; const before = markerCalls;
        const response = await invoke();
        assert.equal(response.status, 303);
        assert.equal(new URL(response.headers.get('location')!).origin, origin);
        assert.equal(new URL(response.headers.get('location')!).pathname, '/logout');
        assert.equal(markerCalls, before + 1);
      });
    }
    assert.equal(issuerLogoutCalls, 0, 'Only the browser receives a deliberate issuer handoff; the server never replays it');
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    for (const name of names) { if (previous[name] === undefined) delete process.env[name]; else process.env[name] = previous[name]; }
  }
});
