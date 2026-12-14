import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { tokenVerifier } from '../src/auth.js';
import type { Config } from '../src/config.js';

/** Exercise the actual signed bearer/JWKS boundary, not an unverified payload. */
test('signed malformed session claims cannot become legacy SID-absent authentication', async t => {
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const jwk = { ...await exportJWK(publicKey), kid: 'owned-session-claims', alg: 'RS256', use: 'sig' };
  const server = createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ keys: [jwk] }));
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const issuer = `http://127.0.0.1:${(server.address() as { port: number }).port}/realms/owned`;
  const settings: Config = { databaseUrl: '', issuer, audience: 'accesslobby-api',
    allowedClients: ['owned-peer'], port: 3001, version: 'owned', operatorMfaRequired: false, publicRegistrationEnabled: false };
  const verify = tokenVerifier(settings, `${issuer}/jwks`);
  const sign = (extra: Record<string, unknown>) => new SignJWT({
    azp: 'owned-peer', ...extra,
  }).setProtectedHeader({ alg: 'RS256', kid: jwk.kid }).setIssuer(issuer)
    .setAudience(settings.audience).setSubject('owned-subject')
    .setIssuedAt().setExpirationTime('5m').sign(privateKey);
  try {
    await t.test('absent legacy SID and present opaque string SID retain their distinct shapes', async () => {
      const legacy = await verify(await sign({}));
      assert.equal(Object.hasOwn(legacy, 'sid'), false);
      assert.equal((await verify(await sign({ sid: 'owned-browser' }))).sid, 'owned-browser');
    });
    await t.test('every present malformed SID is rejected after signature verification', async () => {
      for (const sid of [null, false, 7, {}, [], ['owned-browser'], '']) {
        await assert.rejects(verify(await sign({ sid })), /Invalid subject, client, expiry, issue time or session/);
      }
    });
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
