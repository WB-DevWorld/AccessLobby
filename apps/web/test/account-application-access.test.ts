import assert from 'node:assert/strict';
import { test } from 'node:test';
import { accountApplicationAccessContract, accountApplicationAccessPath, parseAccountApplicationAccess } from '../lib/account-application-access';

const id = '11111111-1111-4111-8111-111111111111';
const application = { id, clientId: 'own-grant-app', name: 'Own grant app', status: 'active', admission: 'grant_required', trustClass: 'first_party' };
const grant = { status: 'active', grantedAt: '2026-11-28T10:00:00.000Z', expiresAt: null, revokedAt: null };
const row = { application, grant, admitted: true, reason: 'grant_active', launchUrl: 'https://app.example.test/' };
const payload = { contract: accountApplicationAccessContract, grants: [row], nextCursor: null };

test('my access parses only bounded safe personal assignment metadata and canonical paging paths', () => {
  assert.deepEqual(parseAccountApplicationAccess(payload), { grants: [row], nextCursor: null });
  const narrowed = parseAccountApplicationAccess({ ...payload, personId: 'other-person', grants: [{ ...row, personId: 'other-person',
    application: { ...application, redirectUri: 'https://private-config.example.test/', owner: 'private-owner' }, grant: { ...grant, grantedBy: 'private-actor' } }] });
  for (const value of ['other-person', 'private-config', 'private-owner', 'private-actor']) assert(!JSON.stringify(narrowed).includes(value));
  assert.equal(accountApplicationAccessPath(undefined), '/v1/account/application-access');
  assert.equal(accountApplicationAccessPath(id.toUpperCase()), `/v1/account/application-access?after=${id}`);
  for (const value of ['', null, [], 'https://foreign.invalid', `${id}?personId=another`, '0 OR 1=1']) assert.equal(accountApplicationAccessPath(value), null);
  for (const bad of [null, [], { ...payload, contract: 'accesslobby.application-grants.v0.1' }, { ...payload, nextCursor: 'private-token' },
    { ...payload, nextCursor: id }, { ...payload, grants: Array.from({ length: 26 }, () => row) }, { ...payload, grants: [row, row] }]) assert.equal(parseAccountApplicationAccess(bad), null);
});

test('my access distinguishes individual status, current app availability and open admission without inventing links', () => {
  const noLink = { application, grant, admitted: true, reason: 'grant_active' };
  for (const status of ['expired', 'revoked']) {
    const item = { ...noLink, grant: { ...grant, status, expiresAt: '2026-11-20T10:00:00.000Z' }, admitted: false, reason: `grant_${status}` };
    assert(parseAccountApplicationAccess({ ...payload, grants: [item] }));
    assert.equal(parseAccountApplicationAccess({ ...payload, grants: [{ ...item, launchUrl: row.launchUrl }] }), null);
    assert.equal(parseAccountApplicationAccess({ ...payload, grants: [{ ...item, admitted: true }] }), null);
  }
  for (const status of ['requested', 'suspended', 'cancelled']) {
    const item = { ...noLink, application: { ...application, status }, admitted: false, reason: 'application_unavailable' };
    assert(parseAccountApplicationAccess({ ...payload, grants: [item] }));
    assert.equal(parseAccountApplicationAccess({ ...payload, grants: [{ ...item, launchUrl: row.launchUrl }] }), null);
  }
  const open = { ...row, application: { ...application, admission: 'authenticated_open' }, grant: { ...grant, status: 'revoked' }, reason: 'authenticated_open' };
  assert(parseAccountApplicationAccess({ ...payload, grants: [open] }));
  assert.equal(parseAccountApplicationAccess({ ...payload, grants: [{ ...open, admitted: false }] }), null);
  for (const bad of [{ ...row, reason: 'oauth_consent' }, { ...row, application: { ...application, status: 'unregistered' } },
    { ...row, application: { ...application, name: 'Bad\nname' } }, { ...row, grant: { ...grant, status: 'expired' } },
    { ...row, grant: { ...grant, grantedAt: '2026-02-30T10:00:00.000Z' } }]) assert.equal(parseAccountApplicationAccess({ ...payload, grants: [bad] }), null);
});

test('my access refuses malformed, private and credential-bearing launch links even when the app is admitted', () => {
  for (const launchUrl of ['javascript:alert(1)', '//foreign.invalid/', 'http://app.example.test/', 'https://user:pass@app.example.test/',
    'https://app.example.test/?token=secret', 'https://app.example.test/#receipt', 'https://127.0.0.1/', 'https://a.localhost/',
    'https://a.internal/', 'https://app.example.test//ambiguous', 'https://app.example.test/%2fattack']) {
    assert.equal(parseAccountApplicationAccess({ ...payload, grants: [{ ...row, launchUrl }] }), null);
  }
  for (const clientId of ['accesslobby-web', 'accesslobby-api']) assert.equal(parseAccountApplicationAccess({ ...payload, grants: [{ ...row, application: { ...application, clientId } }] }), null);
});
