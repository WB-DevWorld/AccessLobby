import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import test from 'node:test';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { tokenVerifier } from '../src/auth.js';
import { config } from '../src/config.js';
import { assertOperatorAssurance, operatorAssuranceCapability } from '../src/operator-assurance.js';
import { OperatorError } from '../src/operators.js';

const environment = { DATABASE_URL: 'postgresql://local.invalid/fixture', OIDC_ISSUER: 'https://assurance.fixture.invalid',
  OIDC_API_AUDIENCE: 'accesslobby-api', ALLOWED_CLIENT_IDS: 'accesslobby-web,fixture-peer' };
const stepUp = (error: unknown) => error instanceof OperatorError && error.status === 403 && error.code === 'operator_step_up_required';
const denied = (error: unknown) => error instanceof OperatorError && error.status === 403 && error.code === 'operator_access_denied';

test('operator MFA policy defaults off and accepts only explicit lowercase booleans', () => {
  assert.equal(config(environment).operatorMfaRequired, false);
  assert.equal(config({ ...environment, OPERATOR_MFA_REQUIRED: 'false' }).operatorMfaRequired, false);
  assert.equal(config({ ...environment, OPERATOR_MFA_REQUIRED: 'true' }).operatorMfaRequired, true);
  for (const value of ['', 'TRUE', 'False', '1', '0', 'yes', ' true ', 'null']) {
    assert.throws(() => config({ ...environment, OPERATOR_MFA_REQUIRED: value }), /OPERATOR_MFA_REQUIRED must be true or false/);
  }
  assert.deepEqual(operatorAssuranceCapability(true), { operatorMfaRequired: true, operatorMfaAcr: '2' });
  assert.deepEqual(operatorAssuranceCapability(false), { operatorMfaRequired: false, operatorMfaAcr: '2' });
  assert.throws(() => operatorAssuranceCapability(undefined as unknown as boolean));
});

test('local signed-token fixtures qualify API assurance logic, not native engine MFA', async () => {
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const other = await generateKeyPair('RS256');
  const jwk = { ...await exportJWK(publicKey), kid: 'assurance-fixture', use: 'sig', alg: 'RS256' };
  const server = createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'application/json' }); response.end(JSON.stringify({ keys: [jwk] }));
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  try {
    const settings = config(environment);
    const verify = tokenVerifier(settings, `http://127.0.0.1:${(server.address() as { port: number }).port}/jwks`);
    const sign = (claims: Record<string, unknown>, key = privateKey, audience = settings.audience) =>
      new SignJWT({ azp: 'accesslobby-web', sid: 'owned-browser', ...claims })
        .setProtectedHeader({ alg: 'RS256', kid: jwk.kid }).setIssuer(settings.issuer).setSubject('owned-person')
        .setAudience(audience).setIssuedAt().setExpirationTime('5m').sign(key);
    const strong = await verify(await sign({ acr: '2' }));
    assert.equal(strong.acr, '2');
    for (const role of ['support_reader', 'application_reviewer', 'identity_operator', 'application_operator']) {
      assert.doesNotThrow(() => assertOperatorAssurance(strong, [role], true));
    }
    for (const acr of [undefined, '0', '1', '2 ', ' 2', '2.0', 2, ['2'], { value: '2' }, null]) {
      const weak = await verify(await sign({ acr, realm_access: { roles: ['operator-mfa-marker', 'identity_operator'] }, amr: ['pwd', 'otp'] }));
      assert.equal(weak.acr, typeof acr === 'string' ? acr : undefined);
      assert.throws(() => assertOperatorAssurance(weak, ['identity_operator'], true), stepUp);
      assert.doesNotThrow(() => assertOperatorAssurance(weak, ['identity_operator'], false));
    }
    const peer = await verify(await sign({ acr: '2', azp: 'fixture-peer' }));
    for (const required of [true, false]) {
      assert.throws(() => assertOperatorAssurance(peer, ['identity_operator'], required), denied);
      assert.throws(() => assertOperatorAssurance(strong, [], required), denied);
      assert.throws(() => assertOperatorAssurance(strong, ['operator-mfa-marker', 'organization_owner'], required), denied);
    }
    await assert.rejects(verify(await sign({ acr: '2' }, other.privateKey)));
    await assert.rejects(verify(await sign({ acr: '2' }, privateKey, 'accesslobby-web')));
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
});
