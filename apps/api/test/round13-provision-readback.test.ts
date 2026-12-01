import assert from 'node:assert/strict';
import { test } from 'node:test';
import { matchesClient, reconcileClient, representation } from '../src/provision-app.js';

const wanted = representation({ id: '00000000-0000-4000-8000-000000000001', client_id: 'readback-fixture',
  name: 'Readback fixture', owner_person_id: '00000000-0000-4000-8000-000000000002',
  platform: 'web', redirect_uri: 'https://readback.example.test/callback', logout_uri: 'https://readback.example.test/',
  backchannel_logout_uri: null, status: 'requested', trust_class: 'unreviewed', owner_active: true,
  visibility: 'hidden', admission: 'grant_required', origin_challenge: 'fixture-challenge',
  origin_verified_at: null, origin_verified_host: null, review_revision: '0' });
const expected = wanted.protocolMappers![0]!;
const unrelated = { name: 'display-name', protocol: 'openid-connect', protocolMapper: 'oidc-full-name-mapper',
  config: { 'access.token.claim': 'true', 'id.token.claim': 'true', 'claim.name': 'name' } };

test('approved native mapper readback tolerates generated metadata and unrelated profile mapping', () => {
  const native = { ...expected, id: 'native-generated-id', consentRequired: false };
  assert.equal(matchesClient(wanted, wanted, [native]), true);
  assert.equal(matchesClient(wanted, wanted, [unrelated, native]), true);
});

test('duplicate approved names cannot hide a conflicting audience mapper after the first match', () => {
  const conflicting = { ...expected, config: { ...expected.config, 'id.token.claim': 'true' } };
  assert.equal(matchesClient(wanted, wanted, [expected, conflicting]), false);
  assert.equal(matchesClient(wanted, wanted, [conflicting, expected]), false);
});

test('an extra audience mapper cannot change the approved token audience under a different name', () => {
  assert.equal(matchesClient(wanted, wanted, [expected, { ...expected, name: 'unreviewed-audience',
    config: { ...expected.config, 'included.client.audience': 'unreviewed-api', 'id.token.claim': 'true' } }]), false);
  assert.equal(matchesClient(wanted, wanted, [expected, { ...unrelated, name: 'audience-claim',
    config: { ...unrelated.config, 'claim.name': 'aud' } }]), false);
});

test('the approved mapper must actually belong to the OIDC protocol', () => {
  assert.equal(matchesClient(wanted, wanted, [{ ...expected, protocol: 'saml' }]), false);
  const { protocol: _protocol, ...withoutProtocol } = expected;
  assert.equal(matchesClient(wanted, wanted, [withoutProtocol]), false);
});

test('private reconciliation refuses ambiguous existing client readback without changing IAM', async () => {
  let writes = 0;
  const endpoint = 'http://iam:8080/admin/realms/accesslobby-first-party/clients';
  const fetcher = (async (url: string | URL | Request, init?: RequestInit) => {
    if (init?.method && init.method !== 'GET') writes++;
    if (String(url) === endpoint + '?clientId=readback-fixture') return Response.json([{ id: 'native-id', clientId: wanted.clientId }]);
    if (String(url) === endpoint + '/native-id') return Response.json({ ...wanted, id: 'native-id' });
    if (String(url) === endpoint + '/native-id/protocol-mappers/models') return Response.json([expected,
      { ...expected, name: 'unreviewed-audience', config: { ...expected.config, 'id.token.claim': 'true' } }]);
    throw new Error('Unexpected fixture request');
  }) as typeof fetch;
  await assert.rejects(reconcileClient('http://iam:8080', 'accesslobby-first-party', 'fixture-token', wanted, fetcher),
    /differs from approved configuration/);
  assert.equal(writes, 0);
});
