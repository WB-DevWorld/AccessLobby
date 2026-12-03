import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import test from 'node:test';
import { exportJWK, generateKeyPair, SignJWT, type JWTPayload } from 'jose';
import { challenge, exchange } from '../lib/oidc';

/** Real local token/JWKS endpoints, not a replacement for jwtVerify. */
async function fixture() {
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const jwk = { ...await exportJWK(publicKey), kid: 'protocol-fixture', alg: 'RS256', use: 'sig' };
  const keys = ['WEB_BASE_URL', 'OIDC_ISSUER', 'OIDC_CLIENT_ID'] as const;
  const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  const flow = challenge();
  const client = 'accesslobby-web';
  let issuer = '', requests = 0;
  let idChange: (claims: JWTPayload) => void = () => {};
  let accessChange: (claims: JWTPayload) => void = () => {};
  const sign = (claims: JWTPayload) => new SignJWT(claims)
    .setProtectedHeader({ alg: 'RS256', kid: jwk.kid }).sign(privateKey);
  const upstream = createServer(async (request, response) => {
    const send = (body: unknown, status = 200) => {
      response.writeHead(status, { 'content-type': 'application/json' }); response.end(JSON.stringify(body));
    };
    try {
      const path = new URL(request.url!, issuer).pathname;
      if (path.endsWith('/.well-known/openid-configuration')) return send({ issuer,
        authorization_endpoint: `${issuer}/authorize`, token_endpoint: `${issuer}/token`,
        jwks_uri: `${issuer}/jwks`, end_session_endpoint: `${issuer}/logout` });
      if (path.endsWith('/jwks')) return send({ keys: [jwk] });
      if (path.endsWith('/token')) {
        let body = ''; for await (const chunk of request) body += chunk;
        const fields = new URLSearchParams(body);
        assert.equal(request.method, 'POST');
        assert.equal(fields.get('grant_type'), 'authorization_code');
        assert.equal(fields.get('client_id'), client);
        assert.equal(fields.get('code'), 'owned-test-code');
        assert.equal(fields.get('code_verifier'), flow.verifier);
        assert.equal(fields.get('redirect_uri'), 'http://localhost:3000/auth/callback');
        requests++;
        const now = Math.floor(Date.now() / 1000);
        const id: JWTPayload = { iss: issuer, sub: 'owned-person', aud: client, iat: now, exp: now + 300,
          nonce: flow.nonce, sid: 'owned-browser-session' };
        const access: JWTPayload = { iss: issuer, sub: id.sub, aud: 'accesslobby-api', azp: client,
          iat: now, exp: now + 300, sid: id.sid };
        idChange(id); accessChange(access);
        return send({ id_token: await sign(id), access_token: await sign(access), expires_in: 300 });
      }
      send({}, 404);
    } catch { send({}, 500); }
  });
  upstream.listen(0, '127.0.0.1'); await once(upstream, 'listening');
  issuer = `http://127.0.0.1:${(upstream.address() as { port: number }).port}/realms/owned`;
  process.env.WEB_BASE_URL = 'http://localhost:3000';
  process.env.OIDC_ISSUER = issuer; process.env.OIDC_CLIENT_ID = client;
  return {
    flow, client,
    set(id: typeof idChange = () => {}, access: typeof accessChange = () => {}) { idChange = id; accessChange = access; },
    run(nonce = flow.nonce) { return exchange('owned-test-code', flow.verifier, nonce); },
    get requests() { return requests; },
    async close() {
      await new Promise<void>(resolve => upstream.close(() => resolve()));
      for (const key of keys) { if (previous[key] === undefined) delete process.env[key]; else process.env[key] = previous[key]; }
    },
  };
}

test('web code exchange validates signed OIDC and bearer claims through real HTTP/JWKS', async t => {
  const f = await fixture();
  try {
    await t.test('current own-client string and singleton-array ID audiences succeed; legacy absent SID remains compatible', async () => {
      for (const aud of [f.client, [f.client]]) {
        f.set(id => { id.aud = aud; });
        assert.equal((await f.run()).expires_in, 300);
      }
      f.set(id => { id.azp = f.client; delete id.sid; }, access => { delete access.sid; delete access.iat; });
      assert.equal((await f.run()).expires_in, 300);
      const withinClockTolerance = (claims: JWTPayload) => { claims.exp = Math.floor(Date.now() / 1000) - 2; };
      f.set(withinClockTolerance, withinClockTolerance);
      assert.equal((await f.run()).expires_in, 300);
    });
    await t.test('signed ID tokens require numeric expiry, subject and issued-at claims', async () => {
      for (const change of [
        (id: JWTPayload) => { delete id.exp; },
        (id: JWTPayload) => { id.exp = 0; },
        (id: JWTPayload) => { id.exp = Math.floor(Date.now() / 1000) - 10; },
        (id: JWTPayload) => { delete id.sub; },
        (id: JWTPayload) => { id.sub = ''; },
        (id: JWTPayload) => { delete id.iat; },
        (id: JWTPayload) => { id.iat = -1; },
      ]) { f.set(change); await assert.rejects(f.run()); }
    });
    await t.test('signed issue times reject future or malformed values while preserving clock skew', async () => {
      for (const change of [
        (id: JWTPayload) => { id.iat = Math.floor(Date.now() / 1000) + 60; },
        (id: JWTPayload) => { id.iat = id.exp! + 1; },
      ]) { f.set(change); await assert.rejects(f.run()); }
      for (const issuedAt of [Math.floor(Date.now() / 1000) + 60, -1, 'not-a-timestamp']) {
        f.set(undefined, access => { access.iat = issuedAt as number; });
        await assert.rejects(f.run());
      }
      f.set(id => { id.iat = Math.floor(Date.now() / 1000) + 2; },
        access => { access.iat = Math.floor(Date.now() / 1000) + 2; });
      assert.equal((await f.run()).expires_in, 300, 'the existing five-second verification tolerance is retained');
    });
    await t.test('additional untrusted ID audiences and foreign authorized party reject', async () => {
      for (const change of [
        (id: JWTPayload) => { id.aud = [f.client, 'untrusted-peer']; id.azp = f.client; },
        (id: JWTPayload) => { id.azp = 'untrusted-peer'; },
        (id: JWTPayload) => { id.azp = 9; },
        (id: JWTPayload) => { id.aud = 'untrusted-peer'; },
      ]) { f.set(change); await assert.rejects(f.run()); }
    });
    await t.test('a nonce sent for this flow must be present and equal in the signed ID token', async () => {
      for (const change of [(id: JWTPayload) => { delete id.nonce; }, (id: JWTPayload) => { id.nonce = 'different'; }]) {
        f.set(change); await assert.rejects(f.run());
      }
    });
    await t.test('API bearer must be signed for this issuer, audience, client and ID-token subject/session', async () => {
      for (const change of [
        (access: JWTPayload) => { access.sub = 'another-person'; },
        (access: JWTPayload) => { access.azp = 'untrusted-peer'; },
        (access: JWTPayload) => { access.aud = 'untrusted-api'; },
        (access: JWTPayload) => { access.iss = 'https://untrusted-issuer.test'; },
        (access: JWTPayload) => { access.sid = 'another-browser'; },
        (access: JWTPayload) => { delete access.sid; },
        (access: JWTPayload) => { delete access.exp; },
        (access: JWTPayload) => { access.exp = Math.floor(Date.now() / 1000) - 10; },
        (access: JWTPayload) => { access.nbf = Math.floor(Date.now() / 1000) + 30; },
      ]) { f.set(undefined, change); await assert.rejects(f.run()); }
    });
    assert.ok(f.requests >= 10, 'the rejection cases must reach the actual signed token endpoint');
  } finally { await f.close(); }
});
