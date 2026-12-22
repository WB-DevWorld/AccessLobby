import assert from 'node:assert/strict';
import { test } from 'node:test';
import { auditExternalPrivacy, type ExternalExposure } from '../src/external-privacy.js';

const exposure = (suffix: string): ExternalExposure => {
  const clientId = 'external-' + suffix, subject = 'alx_' + suffix.repeat(43), apiAudience = 'external-api-pilot';
  return { clientId, subject, apiAudience, idToken: { sub: subject, iss: 'https://issuer.example', aud: clientId },
    accessToken: { sub: subject, aud: apiAudience, scope: 'openid' }, userInfo: { sub: subject } };
};
test('privacy gate checks all surfaces and permits only independent minimal identities', () => {
  const a = exposure('a'), b = exposure('b');
  assert.equal(auditExternalPrivacy([a, b], ['internal-person-identifier']).passed, true);
  assert.equal(auditExternalPrivacy([a], []).passed, false);
  b.accessToken!.sub = a.subject;
  b.userInfo.sub = a.subject;
  b.idToken.sid = a.idToken.sid = 'shared-session-identifier';
  b.userInfo.email = 'private@example.test';
  a.accessToken!.organization = { person: 'prefix-internal-person-identifier-suffix' };
  a.accessToken!.aud = ['external-api-pilot', 'accesslobby-api'];
  const audit = auditExternalPrivacy([a, b], ['internal-person-identifier']);
  assert.equal(audit.passed, false);
  for (const code of ['cross_client_identifier', 'undeclared_claim', 'internal_identifier_exposed', 'unexpected_audience', 'subject_contract_mismatch']) {
    assert(audit.findings.some(f => f.code === code));
  }
  const report = JSON.stringify(audit);
  for (const secret of [a.subject, 'shared-session-identifier', 'private@example.test', 'internal-person-identifier']) assert(!report.includes(secret));
});

test('apps of one confirmed company share a subject but never a session identifier', () => {
  const a = { ...exposure('a'), companyGroup: 'company-1' }, b = exposure('b');
  const sister: ExternalExposure = { ...a, clientId: 'external-sister', idToken: { ...a.idToken, aud: 'external-sister' } };
  assert.equal(auditExternalPrivacy([a, sister, b], []).passed, true);
  // One company alone proves nothing about separation between companies.
  assert.deepEqual(auditExternalPrivacy([a, sister], []).findings.map(f => f.code), ['independent_clients_required']);
  // Without the confirmed group, the shared subject is a leak.
  const ungrouped = auditExternalPrivacy([a, { ...sister, companyGroup: undefined }, b], []);
  assert(ungrouped.findings.some(f => f.code === 'cross_client_identifier' && f.claim === 'sub'));
  // A group named like another app's client ID does not join that app.
  const imitation = auditExternalPrivacy([{ ...a, companyGroup: 'external-sister' }, { ...sister, companyGroup: undefined }], []);
  assert(imitation.findings.some(f => f.code === 'cross_client_identifier' && f.claim === 'sub'));
  const split = auditExternalPrivacy([a, { ...b, companyGroup: 'company-1' }, exposure('c')], []);
  assert(split.findings.some(f => f.code === 'company_subject_mismatch'));
  a.idToken.sid = 'shared-session-identifier';
  sister.idToken.sid = 'shared-session-identifier';
  assert(auditExternalPrivacy([a, sister, b], []).findings.some(f => f.code === 'cross_client_identifier' && f.claim === 'sid'));
});

test('an unreadable access token and an allowed claim pass, and an undeclared claim still fails', () => {
  const a: ExternalExposure = { ...exposure('a'), apiAudience: undefined, accessToken: null, allowedClaims: ['email'] };
  const b: ExternalExposure = { ...exposure('b'), apiAudience: undefined, accessToken: null };
  a.userInfo.email = 'ama@example.test';
  assert.equal(auditExternalPrivacy([a, b], []).passed, true);
  b.userInfo.email = 'ama@example.test';
  assert.deepEqual(auditExternalPrivacy([a, b], []).findings.map(f => [f.code, f.claim]), [['undeclared_claim', 'email']]);
});
