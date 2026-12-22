import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateClaims } from '../src/auth.js';
import type { Config } from '../src/config.js';

const settings: Config = { databaseUrl: '', issuer: 'https://identity.example/realms/first-party',
  audience: 'accesslobby-api', allowedClients: ['accesslobby-web', 'poii'], port: 3001, version: 'test', operatorMfaRequired: false, publicRegistrationEnabled: false };
const expiresAt = 1795630300;
test('requires issuer, subject and allowlisted client', () => {
  assert.deepEqual(validateClaims({ iss: settings.issuer, sub: 'subject', azp: 'poii', exp: expiresAt }, settings),
    { issuer: settings.issuer, subject: 'subject', client: 'poii', expiresAt });
  for (const claim of [
    { iss: 'https://wrong', sub: 'subject', azp: 'poii' },
    { iss: settings.issuer, sub: '', azp: 'poii' },
    { iss: settings.issuer, sub: 'subject', azp: 'unknown' }
  ]) assert.throws(() => validateClaims(claim, settings));
});

test('only safe current integer token issue times are accepted for lifecycle checks', () => {
  const base = { iss: settings.issuer, sub: 'subject', azp: 'poii', exp: expiresAt };
  assert.equal(validateClaims({ ...base, iat: 1795630000 }, settings).issuedAt, 1795630000);
  for (const iat of [-1, 0.5, Number.MAX_SAFE_INTEGER + 1, '1795630000', null, Math.floor(Date.now() / 1000) + 60]) {
    assert.throws(() => validateClaims({ ...base, iat } as any, settings));
  }
  const withinTolerance = Math.floor(Date.now() / 1000) + 2;
  assert.equal(validateClaims({ ...base, iat: withinTolerance }, settings).issuedAt, withinTolerance);
});

test('every validated bearer has a finite explicit integer expiry while legacy issue-time absence remains supported', () => {
  const base = { iss: settings.issuer, sub: 'subject', azp: 'poii' };
  for (const exp of [undefined, null, 0, -1, 0.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1, '1795630300']) {
    assert.throws(() => validateClaims({ ...base, exp } as any, settings));
  }
  const accepted = validateClaims({ ...base, exp: expiresAt }, settings);
  assert.equal(accepted.expiresAt, expiresAt);
  assert.equal(accepted.issuedAt, undefined);
});

test('a signed sign-in time is carried only when it is a current safe integer no later than the issue time', () => {
  const now = Math.floor(Date.now() / 1000);
  const base = { iss: settings.issuer, sub: 'subject', azp: 'poii', exp: now + 300, iat: now - 60 };
  assert.equal(validateClaims({ ...base, auth_time: now - 3600 }, settings).authTime, now - 3600);
  assert.equal(validateClaims({ ...base, auth_time: base.iat }, settings).authTime, base.iat, 'a first token may be issued in its sign-in second');
  assert.equal(validateClaims(base, settings).authTime, undefined, 'absent auth_time keeps the legacy issue-time rule');
  assert.equal(validateClaims({ ...base, iat: undefined, auth_time: now - 10 }, settings).authTime, now - 10);
  for (const auth_time of [-1, 0.5, Number.MAX_SAFE_INTEGER + 1, Number.NaN, Number.POSITIVE_INFINITY, String(now - 10), null, true, {},
    now + 60, base.iat + 1]) {
    assert.throws(() => validateClaims({ ...base, auth_time } as any, settings),
      `malformed, future or post-issue auth_time ${String(auth_time)} must be refused, not discarded into the legacy path`);
  }
  assert.throws(() => validateClaims({ ...base, iat: undefined, auth_time: now + 60 } as any, settings));
});

test('only an address the signed token calls verified is carried, in lower case', () => {
  const base = { iss: settings.issuer, sub: 'subject', azp: 'poii', exp: Math.floor(Date.now() / 1000) + 300 };
  assert.equal(validateClaims({ ...base, email: 'Ada@Example.test', email_verified: true }, settings).verifiedEmail, 'ada@example.test');
  for (const claims of [{ email: 'ada@example.test' }, { email: 'ada@example.test', email_verified: false },
    { email: 'ada@example.test', email_verified: 'true' }, { email_verified: true }, { email: 7, email_verified: true }]) {
    assert(!('verifiedEmail' in validateClaims({ ...base, ...claims } as any, settings)));
  }
});
