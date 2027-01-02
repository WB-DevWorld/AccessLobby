import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AccountAccessState } from '../components/ui';
import { accountLoginDestination, accountLoginHref, accountLoginReturn, sealedLoginReturn } from '../lib/auth-return';
import { GET } from '../app/auth/login/route';
import { unseal } from '../lib/oidc';

const id = 'A81B1DB0-98B3-4E61-9922-E1BEDFEFBA11';
const staticPages = ['/account', '/identity', '/contexts', '/apps', '/apps/access', '/apps/connected', '/apps/manage', '/apps/manage/agents', '/apps/sharing', '/apps/manage/groups', '/apps/manage/tests', '/switch', '/security', '/security/history'];

test('account continuation accepts only its finite GET pages and exact UUID detail routes', () => {
  for (const path of staticPages) {
    assert.equal(accountLoginReturn(path), path); assert.equal(sealedLoginReturn(path), path);
    assert.equal(new URL(accountLoginHref(path), 'https://account.example.test').searchParams.get('returnTo'), path);
  }
  for (const section of ['organizations', 'apps/manage']) {
    const path = `/${section}/${id}`;
    assert.equal(accountLoginReturn(path), `/${section}/${id.toLowerCase()}`);
  }
  assert.equal(accountLoginReturn(`/apps/manage/${id}/grants`), `/apps/manage/${id.toLowerCase()}/grants`);
  assert.equal(accountLoginDestination(`/apps/manage/${id}/grants`), 'the app’s entry grants');
  assert.equal(accountLoginReturn(`/apps/manage/agents/${id}`), `/apps/manage/agents/${id.toLowerCase()}`);
  assert.equal(accountLoginDestination(`/apps/manage/agents/${id}`), 'the service or AI agent');
  assert.equal(accountLoginDestination('/apps/manage/agents'), 'your services and AI agents');
  for (const [path, words] of [[`/apps/agents/${id}`, 'the AI agent'], [`/apps/manage/${id}/agents`, 'the services and agents that use the app'], [`/apps/manage/${id}/market`, 'the market insights'],
    ['/apps/agents', 'the AI agents acting for you'], ['/apps/record', 'what you agreed to share']] as const) {
    assert.equal(accountLoginReturn(path), path.toLowerCase()); assert.equal(accountLoginDestination(path), words);
  }
  assert.equal(accountLoginReturn(`/apps/manage/${id}/insights`), `/apps/manage/${id.toLowerCase()}/insights`);
  assert.equal(accountLoginDestination(`/apps/manage/${id}/insights`), 'the app’s insights');
  assert.equal(accountLoginReturn('/apps/connected/sample-app/organization'), '/apps/connected/sample-app/organization');
  assert.equal(accountLoginDestination('/apps/connected/sample-app/organization'), 'your choice of organization');
  assert.equal(accountLoginReturn('/apps/connected/sample-app/organization?type=business'), '/apps/connected/sample-app/organization?type=business');
  for (const query of ['?type=', '?type=business&next=x', '?type=https://x.test', '?type=business\n', '?created=x']) assert.equal(accountLoginReturn(`/apps/connected/sample-app/organization${query}`), null);
  for (const path of ['/apps/connected/Sample/organization', '/apps/connected/a/b/organization', '/apps/connected/sample-app/organization\n',
    '/apps/connected/sample-app/organization?next=x', '/apps/connected//organization', '/apps/connected/sample-app']) assert.equal(accountLoginReturn(path), null);
  assert.equal(accountLoginDestination(`/apps/manage/${id}/support`), 'the app’s support contact');
  assert.equal(accountLoginDestination(`/apps/manage/${id}/keys`), 'the app’s keys');
  assert.equal(accountLoginDestination(`/apps/manage/${id}/change`), 'the change to your app');
  assert.equal(accountLoginReturn(`/apps/manage/${id}/connection`), `/apps/manage/${id.toLowerCase()}/connection`);
  assert.equal(accountLoginDestination(`/apps/manage/${id}/connection`), 'the app’s connection page');
  for (const path of [undefined, null, [], {}, '', '/', '/admin', '/admin/audit/export', '/auth/logout', '/security/action',
    '/security/', '/security?after=private', '/security#ending', '/SECURITY', '//attacker.example/security',
    'https://attacker.example/security', '/%73ecurity', '/account/../security', '/security\\history', '/security\r\nLocation: /admin',
    `/organizations/${id}/members`, `/organizations/${id}/action`, `/organizations/${id}\n`, `/apps/manage/${id}/grants/`, `/organizations/${id}/grants`, `/organizations/${id}/insights`, `/organizations/${id}/connection`,
    `/apps/manage/${id}/grants/export`, `/apps/manage/agents/${id}/key`, `/apps/agents/${id}/action`, `/organizations/${id}/market`, `/organizations/${id}/agents`, `/apps/manage/agents/${id}\n`, '/organizations/not-a-uuid', '/apps/manage/%2e%2e']) {
    assert.equal(accountLoginReturn(path), null);
    assert.equal(accountLoginHref(path), '/auth/login');
  }
  assert.equal(accountLoginHref('/security/history', true), '/auth/login?intent=switch&returnTo=%2Fsecurity%2Fhistory');
});

test('signed-out and restricted account gates preserve only a validated read destination', () => {
  const signedOut = renderToStaticMarkup(createElement(AccountAccessState, { result: { state: 'signed-out' }, returnTo: '/security/history' }));
  assert.match(signedOut, /Sign in with AccessLobby to continue to your session history/);
  assert.match(signedOut, /href="\/auth\/login\?returnTo=%2Fsecurity%2Fhistory"/);
  assert(!signedOut.includes('intent=switch'));
  const restricted = renderToStaticMarkup(createElement(AccountAccessState, { result: { state: 'restricted' }, returnTo: '/security' }));
  assert.doesNotMatch(restricted, /continue to your app sessions/);
  assert.match(restricted, /href="\/help#support">Get help</);
  assert(!signedOut.includes('Get help'));
  assert.match(restricted, /href="\/accounts\?returnTo=%2Fsecurity"/);
  const applicationId = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
  assert.equal(accountLoginDestination(`/apps/manage/${applicationId}`), 'the application request');
  assert.equal(accountLoginDestination(`/organizations/${applicationId}`), 'the organization page');
  for (const path of ['/apps/manage/private-name', '/security/history?token=private', '//untrusted.test/apps', '/admin']) {
    assert.equal(accountLoginDestination(path), 'your account');
  }
  const invalid = renderToStaticMarkup(createElement(AccountAccessState, { result: { state: 'signed-out' }, returnTo: 'https://attacker.example' }));
  assert(!invalid.includes('attacker')); assert.match(invalid, /href="\/auth\/login"/);
});

test('real discovery and fresh encrypted OIDC flows carry account continuation without exposing it to the issuer', async () => {
  const keys = ['WEB_BASE_URL', 'OIDC_ISSUER', 'OIDC_CLIENT_ID', 'SESSION_SECRET'] as const;
  const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  let issuer = '', discoveries = 0;
  const server = createServer((request, response) => {
    assert.equal(request.url, '/realms/account-continuation/.well-known/openid-configuration'); discoveries++;
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ issuer, authorization_endpoint: issuer + '/authorize', token_endpoint: issuer + '/token',
      jwks_uri: issuer + '/jwks', end_session_endpoint: issuer + '/logout' }));
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  issuer = `http://127.0.0.1:${(server.address() as { port: number }).port}/realms/account-continuation`;
  process.env.WEB_BASE_URL = 'http://localhost:3000'; process.env.OIDC_ISSUER = issuer;
  process.env.OIDC_CLIENT_ID = 'accesslobby-web'; process.env.SESSION_SECRET = randomBytes(32).toString('base64url');
  try {
    const states = new Set();
    for (const target of [...staticPages, `/organizations/${id}`, `/apps/manage/${id}`]) {
      const response = await GET(new Request('http://localhost:3000/auth/login?' + new URLSearchParams({ returnTo: target })));
      const authorization = new URL(response.headers.get('location')!), pending = await unseal(response.cookies.get('al-flow')!.value);
      assert.equal(pending.returnTo, accountLoginReturn(target)); assert.equal(pending.state, authorization.searchParams.get('state'));
      assert.equal(authorization.searchParams.get('code_challenge'), createHash('sha256').update(String(pending.verifier)).digest('base64url'));
      assert.equal(authorization.searchParams.get('code_challenge_method'), 'S256');
      assert.equal(authorization.searchParams.get('redirect_uri'), 'http://localhost:3000/auth/callback');
      assert.equal(authorization.searchParams.has('returnTo'), false); assert.equal(authorization.searchParams.has('acr_values'), false);
      assert.equal(response.cookies.get('al-session'), undefined); states.add(pending.state);
    }
    assert.equal(states.size, staticPages.length + 2);
    const renewal = await GET(new Request('http://localhost:3000/auth/login?intent=renew&returnTo=%2Fsecurity%2Fhistory'));
    const renewAt = new URL(renewal.headers.get('location')!), renewPending = await unseal(renewal.cookies.get('al-flow')!.value);
    assert.equal(renewAt.searchParams.get('prompt'), 'none'); assert.equal(renewPending.renew, true);
    assert.equal(renewPending.returnTo, '/security/history'); assert.equal(renewPending.state, renewAt.searchParams.get('state'));
    const plain = await GET(new Request('http://localhost:3000/auth/login?returnTo=%2Fsecurity'));
    assert.equal(new URL(plain.headers.get('location')!).searchParams.has('prompt'), false);
    assert.equal((await unseal(plain.cookies.get('al-flow')!.value)).renew, undefined);
    const before = discoveries;
    const prefetch = await GET(new Request('http://localhost:3000/auth/login?returnTo=%2Fsecurity', { headers: { rsc: '1' } }));
    assert.equal(prefetch.status, 204); assert.equal(prefetch.headers.get('set-cookie'), null);
    for (const query of ['returnTo=%2Fsecurity%2Faction', 'returnTo=%2Fsecurity%3Ftoken%3Dsecret',
      'returnTo=%2Fsecurity&returnTo=%2Faccount', 'intent=operator&returnTo=%2Fsecurity', 'returnTo=https%3A%2F%2Fattacker.example',
      'intent=renew', 'intent=renew&returnTo=%2Fadmin', 'intent=renew&returnTo=%2Fsecurity%2Faction']) {
      const response = await GET(new Request('http://localhost:3000/auth/login?' + query));
      assert.equal(response.headers.get('location'), 'http://localhost:3000/?error=login_failed');
      assert.equal(response.headers.get('set-cookie'), null);
    }
    assert.equal(discoveries, before);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    for (const key of keys) { if (previous[key] === undefined) delete process.env[key]; else process.env[key] = previous[key]; }
  }
});
