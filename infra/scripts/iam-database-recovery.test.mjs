import test from 'node:test';
import assert from 'node:assert/strict';
import { nativeClaims, imageIdentity, ownedIdentity, finalOutcome } from './iam-database-recovery.mjs';

const issuer = 'http://127.0.0.1:18081/realms/al-recovery-owned';
const expected = { issuer, client: 'accesslobby-recovery-fixture', nonce: 'owned-nonce', now: 1000 };
const id = { iss: issuer, aud: expected.client, sub: 'owned-native-subject', nonce: expected.nonce, iat: 900, exp: 1200 };
const access = { iss: issuer, aud: 'accesslobby-api', azp: expected.client, sub: id.sub, iat: 900, exp: 1200 };

test('restored login still requires current signed issuer, subject, single-client audience and flow nonce', () => {
  assert.equal(nativeClaims(id, access, expected), id.sub);
  assert.equal(nativeClaims({ ...id, aud: [expected.client] }, access, expected), id.sub);
  for (const changed of [{ iss: issuer + '-foreign' }, { sub: '' }, { nonce: 'different-flow' }, { aud: [expected.client, 'foreign'] },
    { azp: 'different-client' }, { exp: 1000 }, { exp: '1200' }, { iat: 1001 }, { iat: undefined }]) {
    assert.throws(() => nativeClaims({ ...id, ...changed }, access, expected));
  }
  for (const changed of [{ iss: issuer + '-foreign' }, { sub: 'different-person' }, { azp: 'different-client' }, { exp: 999 }, { iat: undefined }]) {
    assert.throws(() => nativeClaims(id, { ...access, ...changed }, expected));
  }
});

test('cleanup accepts only exact immutable image/container identities and this unique fixture label', () => {
  const container = 'a'.repeat(64), tag = 'c0804873-93ce-4642-96bb-8855a31c01a8';
  assert.equal(imageIdentity('sha256:' + container), 'sha256:' + container);
  assert.equal(ownedIdentity(container, tag, tag), container);
  for (const value of ['postgres:17.11', 'sha256:short', 'sha256:' + 'g'.repeat(64)]) assert.throws(() => imageIdentity(value));
  assert.throws(() => ownedIdentity('short', tag, tag));
  assert.throws(() => ownedIdentity(container, tag, 'another-owner'));
  assert.throws(() => ownedIdentity(container, 'a'.repeat(36), 'a'.repeat(36)));
});

test('failed cleanup cannot overwrite the original failed stage or create a passing report', () => {
  const failed = { phase: 'restored_fresh_authentication', category: 'AssertionError' };
  const result = finalOutcome({ checks: { dumpCompleted: true } }, failed, ['owned_container']);
  assert.equal(result.passed, false); assert.deepEqual(result.failure, failed);
  assert.deepEqual(result.cleanup, { passed: false, failedSteps: ['owned_container'] });
  assert.equal(finalOutcome({}, undefined, ['private_inputs']).passed, false);
  assert.equal(finalOutcome({}, failed, []).passed, false);
  assert.equal(finalOutcome({}, undefined, []).passed, true);
  assert.throws(() => finalOutcome({}, undefined, ['raw private response!']));
});
