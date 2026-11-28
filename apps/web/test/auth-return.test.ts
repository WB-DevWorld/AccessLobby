import assert from 'node:assert/strict';
import test from 'node:test';
import { invitationLoginReturn } from '../lib/auth-return';
import { unseal } from '../lib/oidc';
import { GET } from '../app/auth/login/route';

const invitation = '/invitations/b81b1db0-98b3-4e61-9922-e1bedfefba11';
test('invitation return accepts only an exact local UUID route', () => {
  assert.equal(invitationLoginReturn(invitation), invitation);
  assert.equal(invitationLoginReturn(invitation.toUpperCase()), invitation);
  for (const path of [null, undefined, '/account', '//attacker.test' + invitation, 'https://attacker.test' + invitation,
    invitation + '?token=secret', invitation + '#fragment', invitation + '/', invitation + '/action',
    '/invitations/%2e%2e', '/invitations/../account', '/invitations/not-a-uuid', '\\attacker.test',
    invitation + '\r\nlocation: https://attacker.test']) assert.equal(invitationLoginReturn(path), null);
});

test('login seals the invitation return with state rather than adding it to issuer callback URLs', async () => {
  const keys = ['WEB_BASE_URL', 'OIDC_ISSUER', 'OIDC_CLIENT_ID', 'SESSION_SECRET'] as const;
  const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  const oldFetch = globalThis.fetch;
  process.env.WEB_BASE_URL = 'http://localhost:3000'; process.env.OIDC_ISSUER = 'https://iam.example.test/realms/accesslobby';
  process.env.OIDC_CLIENT_ID = 'accesslobby-web'; process.env.SESSION_SECRET = Buffer.alloc(32, 9).toString('base64url');
  globalThis.fetch = async () => Response.json({ issuer: process.env.OIDC_ISSUER,
    authorization_endpoint: 'https://iam.example.test/auth', token_endpoint: 'https://iam.example.test/token',
    jwks_uri: 'https://iam.example.test/jwks', end_session_endpoint: 'https://iam.example.test/logout' });
  try {
    const response = await GET(new Request(`http://localhost:3000/auth/login?returnTo=${encodeURIComponent(invitation)}`));
    const url = new URL(response.headers.get('location')!);
    assert.equal(url.searchParams.get('redirect_uri'), 'http://localhost:3000/auth/callback');
    assert.equal(url.searchParams.has('returnTo'), false); assert.equal(url.href.includes('b81b1db0'), false);
    const cookie = response.cookies.get('al-flow')!.value;
    const pending = await unseal(cookie);
    assert.equal(pending.returnTo, invitation); assert.equal(pending.state, url.searchParams.get('state'));
    assert.match(response.headers.get('set-cookie') ?? '', /HttpOnly/);
    for (const query of ['returnTo=https://attacker.test', `returnTo=${encodeURIComponent(invitation)}&returnTo=${encodeURIComponent(invitation)}`]) {
      const invalid = await GET(new Request(`http://localhost:3000/auth/login?${query}`));
      assert.equal(invalid.headers.get('location'), 'http://localhost:3000/?error=login_failed');
      assert.equal(invalid.headers.get('set-cookie'), null);
    }
  } finally {
    globalThis.fetch = oldFetch;
    for (const key of keys) { if (previous[key] === undefined) delete process.env[key]; else process.env[key] = previous[key]; }
  }
});
