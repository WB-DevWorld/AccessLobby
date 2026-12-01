import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { challenge, exchange, sealUntil, unseal } from '../lib/oidc';
import { resolveAccountSession } from '../lib/account-landing';
import { webSessionPayload } from '../lib/session-receipt';

/** Genuine local Code+PKCE and signed JWT/JWKS; only this process's clock moves. */
async function fixture() {
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const jwk = { ...await exportJWK(publicKey), kid: 'round13-expiry', alg: 'RS256', use: 'sig' };
  const env = ['WEB_BASE_URL', 'OIDC_ISSUER', 'OIDC_CLIENT_ID', 'SESSION_SECRET'] as const;
  const previous = Object.fromEntries(env.map(key => [key, process.env[key]]));
  const originalNow = Date.now;
  let baseline = originalNow(), offset = 0;
  Date.now = () => baseline + offset;
  let issuer = '', idLifetime = 300, accessLifetime = 300, duration = 300;
  let afterTokenResponse: () => void = () => {};
  let observedIdExpiry = 0, observedAccessExpiry = 0, responseObservedAt = 0;
  const flow = challenge(), client = 'accesslobby-web';
  const sign = (claims: Record<string, unknown>) => new SignJWT(claims)
    .setProtectedHeader({ alg: 'RS256', kid: jwk.kid }).sign(privateKey);
  const server = createServer(async (request, response) => {
    const send = (value: unknown, status = 200) => {
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(JSON.stringify(value));
    };
    try {
      if (request.url?.endsWith('/.well-known/openid-configuration')) return send({ issuer,
        authorization_endpoint: `${issuer}/authorize`, token_endpoint: `${issuer}/token`,
        jwks_uri: `${issuer}/jwks`, end_session_endpoint: `${issuer}/logout` });
      if (request.url?.endsWith('/jwks')) { afterTokenResponse(); return send({ keys: [jwk] }); }
      if (request.url?.endsWith('/token')) {
        let body = ''; for await (const chunk of request) body += chunk;
        const fields = new URLSearchParams(body);
        assert.equal(request.method, 'POST');
        assert.equal(fields.get('grant_type'), 'authorization_code');
        assert.equal(fields.get('code'), 'owned-expiry-code');
        assert.equal(fields.get('code_verifier'), flow.verifier);
        assert.equal(fields.get('client_id'), client);
        assert.equal(fields.get('redirect_uri'), 'http://localhost:3000/auth/callback');
        responseObservedAt = Math.floor(Date.now() / 1000);
        observedIdExpiry = responseObservedAt + idLifetime;
        observedAccessExpiry = responseObservedAt + accessLifetime;
        const identity = { iss: issuer, sub: 'owned-person', aud: client, iat: responseObservedAt,
          exp: observedIdExpiry, nonce: flow.nonce, sid: 'owned-browser' };
        const access = { iss: issuer, sub: identity.sub, aud: 'accesslobby-api', azp: client,
          iat: responseObservedAt, exp: observedAccessExpiry, sid: identity.sid };
        return send({ id_token: await sign(identity), access_token: await sign(access), expires_in: duration });
      }
      send({}, 404);
    } catch { send({}, 500); }
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  issuer = `http://127.0.0.1:${(server.address() as { port: number }).port}/realms/owned`;
  process.env.WEB_BASE_URL = 'http://localhost:3000'; process.env.OIDC_ISSUER = issuer;
  process.env.OIDC_CLIENT_ID = client; process.env.SESSION_SECRET = Buffer.alloc(32, 7).toString('base64url');
  return {
    set(id = 300, access = 300, seconds = 300, elapsedAfterResponse = 0) {
      baseline = originalNow(); offset = 0; idLifetime = id; accessLifetime = access; duration = seconds;
      afterTokenResponse = () => { offset = elapsedAfterResponse * 1000; };
    },
    advance(seconds: number) { offset = seconds * 1000; },
    run() { return exchange('owned-expiry-code', flow.verifier, flow.nonce); },
    get idExpiry() { return observedIdExpiry; },
    get accessExpiry() { return observedAccessExpiry; },
    get responseAt() { return responseObservedAt; },
    async close() {
      Date.now = originalNow;
      await new Promise<void>(resolve => server.close(() => resolve()));
      for (const key of env) {
        if (previous[key] === undefined) delete process.env[key]; else process.env[key] = previous[key];
      }
    },
  };
}

test('web callback retains signed absolute lifetime through later account resolution', async t => {
  const f = await fixture();
  try {
    await t.test('signed API bearer expiry bounds the cookie without redefining ID-token lifetime', async () => {
      f.set(30, 300); let tokens = await f.run();
      assert.equal(tokens.expires_at, f.accessExpiry, 'ID-token verification is separate from the bearer lifetime');
      f.set(300, 45); tokens = await f.run();
      assert.equal(tokens.expires_at, f.accessExpiry);
      const cookie = await sealUntil(webSessionPayload(tokens.access_token), tokens.expires_at);
      assert.equal((await unseal(cookie)).exp, f.accessExpiry);
      f.set(7200, 7200, 7200); tokens = await f.run();
      assert.equal(tokens.expires_at, f.responseAt + 3600, 'the existing one-hour web cap is preserved');
    });
    await t.test('expires_in starts at token response rather than after awaited JWKS', async () => {
      f.set(300, 300, 30, 60);
      const tokens = await f.run();
      assert.equal(tokens.expires_at, f.responseAt + 30);
      await assert.rejects(sealUntil(webSessionPayload(tokens.access_token), tokens.expires_at), /Invalid session expiry/);
    });
    await t.test('a legacy API acknowledgement arriving after signed expiry cannot publish a cookie', async () => {
      f.set(300, 30); const tokens = await f.run();
      assert.equal(tokens.expires_at, f.accessExpiry);
      const person = { id: '11111111-1111-4111-8111-111111111111', status: 'active' };
      const account = await resolveAccountSession(tokens.access_token, tokens.expires_at, 'http://owned-api', async input => {
        if (String(input).endsWith('/v1/me')) return Response.json({ contract: 'accesslobby.identity.v0.1', person });
        f.advance(31);
        return Response.json({ person, contexts: [{ type: 'personal' }], invitations: [] });
      });
      assert.equal(account.destination, '/account');
      const cutoff = Math.min(tokens.expires_at, account.peerSession?.expiresAt ?? tokens.expires_at);
      assert.equal(account.peerSession, undefined, 'absent-only receipt compatibility remains available');
      await assert.rejects(sealUntil(webSessionPayload(tokens.access_token, account.peerSession, account.receiptCheckedAt), cutoff), /Invalid session expiry/);
    });
    await t.test('verification clock tolerance never extends the issued cookie cutoff', async () => {
      f.set(-2, -2); const tokens = await f.run();
      assert.equal(tokens.expires_at, f.idExpiry);
      await assert.rejects(sealUntil(webSessionPayload(tokens.access_token), tokens.expires_at), /Invalid session expiry/);
    });
  } finally { await f.close(); }
});
