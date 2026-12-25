import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import test from 'node:test';
import { GET } from '../app/auth/login/route';
import { invitationLoginReturn, operatorLoginReturn, operatorVerificationHref, sealedLoginReturn } from '../lib/auth-return';
import { unseal } from '../lib/oidc';
import { operatorAccessContext, operatorStepUpError } from '../lib/operator-step-up';

const person = 'b81b1db0-98b3-4e61-9922-e1bedfefba11';
const invitation = `/invitations/${person}`;

test('operator returns allow only supported queryless console pages and keep invitation returns separate', () => {
  const accepted = ['/admin', ...['people', 'operators', 'organizations', 'applications', 'activations', 'audit', 'legal', 'registration', 'approvals', 'changes', 'deletion-requests', 'recovery-requests', 'invitation-reports', 'agents'].map(section => `/admin/${section}`),
    ...['people', 'organizations', 'applications', 'activations'].map(section => `/admin/${section}/${person}`),
    ...['sessions', 'relationships', 'roles'].map(child => `/admin/people/${person}/${child}`),
    ...['readiness', 'launch', 'logo', 'signup', 'suspension'].map(child => `/admin/applications/${person}/${child}`)];
  for (const path of accepted) {
    assert.equal(operatorLoginReturn(path), path);
    assert.equal(sealedLoginReturn(path), path);
    const url = new URL(operatorVerificationHref(path), 'https://web.example.test');
    assert.equal(url.pathname, '/auth/login'); assert.equal(url.searchParams.get('intent'), 'operator');
    assert.equal(url.searchParams.get('returnTo'), path); assert.equal(invitationLoginReturn(path), null);
  }
  assert.equal(operatorLoginReturn(`/admin/people/${person.toUpperCase()}/sessions`), `/admin/people/${person}/sessions`);
  for (const value of [null, undefined, [], {}, '', '/account', invitation, '/admin/', '/admin/audit/export', '/admin/action',
    `/admin/people/${person}/action`, `/admin/organizations/${person}/launch`, `/admin/activations/${person}/sessions`,
    `/admin/people/${person}/launch`, `/admin/people/${person}/signup`, `/admin/organizations/${person}/roles`, `/admin/people/${person}/roles?role=platform_owner`, `/admin/deletion-requests/${person}`, '/admin/people/not-a-uuid', '/admin/../account', '/admin/%2e%2e/account', '/admin%2fpeople',
    '//attacker.example/admin', 'https://attacker.example/admin', '\\attacker.example\\admin', '/admin\\people',
    '/admin?returnTo=https://attacker.example', '/admin#section', '/admin\r\nlocation: https://attacker.example',
    '/admin/people/' + 'a'.repeat(200)]) {
    assert.equal(operatorLoginReturn(value), null);
    assert.equal(new URL(operatorVerificationHref(value), 'https://web.example.test').searchParams.get('returnTo'), '/admin');
  }
  assert.equal(sealedLoginReturn(invitation), invitation);
});

test('only the exact current API denial exposes verification; it never confers ready authority', async () => {
  assert.deepEqual(await operatorAccessContext(person, Response.json({ error: operatorStepUpError, requestId: 'opaque' }, { status: 403 })),
    { state: 'forbidden', reason: 'operator-step-up-required' });
  for (const body of [{ error: 'operator_access_denied' }, { error: 'first_party_only' }, { error: [operatorStepUpError] },
    { error: operatorStepUpError.toUpperCase() }, { detail: operatorStepUpError }, null, []]) {
    assert.deepEqual(await operatorAccessContext(person, Response.json(body, { status: 403 })), { state: 'forbidden' });
  }
  assert.deepEqual(await operatorAccessContext(person, Response.json({ error: operatorStepUpError }, { status: 401 })), { state: 'signed-out' });
  assert.deepEqual(await operatorAccessContext(person, Response.json({ error: operatorStepUpError }, { status: 503 })), { state: 'unavailable' });
  assert.deepEqual(await operatorAccessContext(person, Response.json({ error: operatorStepUpError })), { state: 'unavailable' });
  const access = { contract: 'accesslobby.admin.v0.1', roles: ['support_reader'], capabilities: { read: true, reviewApplications: false } };
  assert.deepEqual(await operatorAccessContext(person, Response.json(access)), { state: 'ready', personId: person, access });
});

test('malformed and oversized denial bodies fail closed without reflecting upstream details', async () => {
  for (const response of [new Response('private-error', { status: 403, headers: { 'content-type': 'application/json' } }),
    new Response(JSON.stringify({ error: operatorStepUpError }), { status: 403, headers: { 'content-type': 'text/html' } }),
    new Response(new Uint8Array([255, 254]), { status: 403, headers: { 'content-type': 'application/json' } })]) {
    assert.deepEqual(await operatorAccessContext(person, response), { state: 'forbidden' });
  }
  let canceled = false;
  const stream = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(new TextEncoder().encode('x'.repeat(4097))); },
    cancel() { canceled = true; } });
  assert.deepEqual(await operatorAccessContext(person, new Response(stream, { status: 403, headers: { 'content-type': 'application/json' } })), { state: 'forbidden' });
  assert.equal(canceled, true);
});

test('real discovery HTTP and encrypted flow bind explicit step-up to fresh state, nonce, PKCE and a local return', async () => {
  const keys = ['WEB_BASE_URL', 'OIDC_ISSUER', 'OIDC_CLIENT_ID', 'SESSION_SECRET', 'PUBLIC_REGISTRATION_ENABLED', 'API_INTERNAL_URL'] as const;
  const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  let issuer = '', discoveries = 0;
  const server = createServer((request, response) => {
    if (request.url === '/v1/public/registration') { response.writeHead(204).end(); return; }
    assert.equal(request.url, '/realms/step-up-fixture/.well-known/openid-configuration'); discoveries++;
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ issuer, authorization_endpoint: `${issuer}/authorize`, token_endpoint: `${issuer}/token`,
      jwks_uri: `${issuer}/jwks`, end_session_endpoint: `${issuer}/logout` }));
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  issuer = `http://127.0.0.1:${(server.address() as { port: number }).port}/realms/step-up-fixture`;
  process.env.WEB_BASE_URL = 'http://localhost:3000'; process.env.OIDC_ISSUER = issuer;
  process.env.API_INTERNAL_URL = new URL(issuer).origin;
  process.env.OIDC_CLIENT_ID = 'accesslobby-web'; process.env.SESSION_SECRET = randomBytes(32).toString('base64url');
  const login = (query: string) => GET(new Request(`http://localhost:3000/auth/login${query ? '?' + query : ''}`));
  try {
    const states = new Set(), nonces = new Set();
    for (const returnTo of ['/admin', `/admin/people/${person}/sessions`]) {
      const response = await login(new URLSearchParams({ intent: 'operator', returnTo, acr_values: '0' }).toString());
      const url = new URL(response.headers.get('location')!), cookie = response.cookies.get('al-flow')!.value;
      const pending = await unseal(cookie);
      assert.equal(url.origin, new URL(issuer).origin); assert.equal(url.searchParams.get('acr_values'), '2');
      assert.equal(url.searchParams.get('prompt'), null); assert.equal(url.searchParams.get('client_id'), 'accesslobby-web');
      assert.equal(url.searchParams.get('redirect_uri'), 'http://localhost:3000/auth/callback');
      assert.equal(url.searchParams.get('response_type'), 'code'); assert.equal(url.searchParams.get('scope'), 'openid profile email');
      assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
      assert.equal(url.searchParams.get('code_challenge'), createHash('sha256').update(String(pending.verifier)).digest('base64url'));
      assert.equal(pending.state, url.searchParams.get('state')); assert.equal(pending.nonce, url.searchParams.get('nonce'));
      assert.equal(pending.returnTo, returnTo); assert.equal(url.searchParams.has('returnTo'), false);
      assert.equal(cookie.split('.').length, 5); assert(!cookie.includes(returnTo));
      assert.match(response.headers.get('set-cookie')!, /HttpOnly/); assert.match(response.headers.get('set-cookie')!, /SameSite=lax/);
      assert.equal(response.cookies.get('al-session'), undefined); states.add(pending.state); nonces.add(pending.nonce);
    }
    assert.equal(states.size, 2); assert.equal(nonces.size, 2);
    assert.equal((await unseal((await login('intent=operator')).cookies.get('al-flow')!.value)).returnTo, '/admin');
    for (const [query, prompt] of [['', null], ['intent=switch', 'login']] as const) {
      const url = new URL((await login(query)).headers.get('location')!);
      assert.equal(url.searchParams.get('acr_values'), null); assert.equal(url.searchParams.get('prompt'), prompt);
    }
    const directInvitation = await login(new URLSearchParams({ returnTo: invitation }).toString());
    assert.equal((await unseal(directInvitation.cookies.get('al-flow')!.value)).returnTo, invitation);
    // A console page is a sealed continuation for ordinary and switch sign-in
    // too; the page itself still requires operator authority and step-up.
    for (const [query, prompt] of [['returnTo=%2Fadmin%2Fpeople', null], ['intent=switch&returnTo=%2Fadmin', 'login']] as const) {
      const response = await login(query);
      const url = new URL(response.headers.get('location')!);
      assert.equal(url.searchParams.get('acr_values'), null); assert.equal(url.searchParams.get('prompt'), prompt);
      assert.equal(url.searchParams.has('returnTo'), false);
      assert.equal((await unseal(response.cookies.get('al-flow')!.value)).returnTo, new URLSearchParams(query).get('returnTo'));
    }
    const beforeInvalid = discoveries;
    for (const query of [new URLSearchParams({ intent: 'operator', returnTo: invitation }).toString(), 'returnTo=%2Fadmin%2Faudit%2Fexport',
      'returnTo=%2Fadmin%3Fq%3Dsecret', 'intent=register&returnTo=%2Fadmin',
      'intent=operator&returnTo=https%3A%2F%2Fattacker.example', 'intent=operator&returnTo=%2Fadmin%3Fq%3Dsecret',
      'intent=operator&intent=switch', 'intent=operator&returnTo=%2Fadmin&returnTo=%2Fadmin', 'intent=other']) {
      const response = await login(query);
      assert.equal(response.headers.get('location'), 'http://localhost:3000/?error=login_failed');
      assert.equal(response.headers.get('set-cookie'), null);
    }
    assert.equal(discoveries, beforeInvalid);
    process.env.PUBLIC_REGISTRATION_ENABLED = 'false';
    assert.equal((await login('intent=register')).headers.get('location'), 'http://localhost:3000/?error=registration_unavailable');
    process.env.PUBLIC_REGISTRATION_ENABLED = 'true';
    const registration = new URL((await login('intent=register')).headers.get('location')!);
    assert.equal(registration.searchParams.get('prompt'), 'create'); assert.equal(registration.searchParams.has('acr_values'), false);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    for (const key of keys) { if (previous[key] === undefined) delete process.env[key]; else process.env[key] = previous[key]; }
  }
});
