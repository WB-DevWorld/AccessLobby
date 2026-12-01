import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import test from 'node:test';
import { exchange } from '../lib/oidc';

const listen = async (server: Server) => {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return `http://127.0.0.1:${(server.address() as { port: number }).port}`;
};
const close = (server: Server) => new Promise<void>(resolve => server.close(() => resolve()));

test('web token exchange never forwards its code or PKCE verifier through an HTTP redirect', async t => {
  for (const status of [301, 302, 303, 307, 308]) {
    await t.test(`refuses a ${status} token-endpoint response before contacting its target`, async () => {
      let targetRequests = 0, tokenRequests = 0, issuer = '';
      const keys = ['WEB_BASE_URL', 'OIDC_ISSUER', 'OIDC_CLIENT_ID'] as const;
      const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
      const target = createServer(async (request, response) => {
        targetRequests++;
        for await (const _chunk of request) { /* Drain only this owned synthetic request. */ }
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end('{}');
      });
      const targetOrigin = await listen(target);
      const upstream = createServer(async (request, response) => {
        if (request.url?.endsWith('/.well-known/openid-configuration')) {
          response.writeHead(200, { 'content-type': 'application/json' });
          return response.end(JSON.stringify({ issuer, authorization_endpoint: `${issuer}/authorize`,
            token_endpoint: `${issuer}/token`, jwks_uri: `${issuer}/jwks`, end_session_endpoint: `${issuer}/logout` }));
        }
        if (request.url?.endsWith('/token')) {
          tokenRequests++;
          let body = ''; for await (const chunk of request) body += chunk;
          const fields = new URLSearchParams(body);
          assert.equal(fields.get('code'), 'owned-redirect-fixture-code');
          assert.equal(fields.get('code_verifier'), 'owned-redirect-fixture-verifier');
          response.writeHead(status, { location: `${targetOrigin}/redirect-target` });
          return response.end();
        }
        response.writeHead(404); response.end();
      });
      try {
        issuer = `${await listen(upstream)}/realms/redirect-fixture`;
        process.env.WEB_BASE_URL = 'http://localhost:3000';
        process.env.OIDC_ISSUER = issuer;
        process.env.OIDC_CLIENT_ID = 'accesslobby-web';
        await assert.rejects(exchange('owned-redirect-fixture-code', 'owned-redirect-fixture-verifier', 'owned-nonce'));
        assert.equal(tokenRequests, 1, 'the actual configured token endpoint must be contacted');
        assert.equal(targetRequests, 0, 'a token redirect target must receive no request');
      } finally {
        await Promise.all([close(upstream), close(target)]);
        for (const key of keys) {
          if (previous[key] === undefined) delete process.env[key]; else process.env[key] = previous[key];
        }
      }
    });
  }
});
