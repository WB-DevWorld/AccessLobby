import assert from 'node:assert/strict';
import test from 'node:test';
import { GET } from '../app/auth/login/route';
import { POST as later } from '../app/two-step/later/route';
import { sealedLoginReturn } from '../lib/auth-return';
import { unseal } from '../lib/oidc';
import { checkTwoStepSignIn, greetingName, rememberTwoStep, shouldPromptTwoStep, twoStepFromCredentials, twoStepGreeting } from '../lib/two-step';

test('only a clear answer from the sign-in service says two-step sign-in is on or off', () => {
  assert.equal(twoStepFromCredentials([{ type: 'otp', userCredentialMetadatas: [{ credential: { id: 'x' } }] }]), 'on');
  assert.equal(twoStepFromCredentials([{ type: 'password', userCredentialMetadatas: [{}] }, { type: 'otp', userCredentialMetadatas: [] }]), 'off');
  // A security key or recovery codes are a second step too; a passkey alone is not.
  const none = { type: 'otp', userCredentialMetadatas: [] };
  assert.equal(twoStepFromCredentials([none, { type: 'webauthn', userCredentialMetadatas: [{}] }]), 'on');
  assert.equal(twoStepFromCredentials([none, { type: 'recovery-authn-codes', userCredentialMetadatas: [{}] }]), 'on');
  assert.equal(twoStepFromCredentials([none, { type: 'webauthn-passwordless', userCredentialMetadatas: [{}] }]), 'off');
  assert.equal(twoStepFromCredentials([none, { type: 'webauthn', userCredentialMetadatas: null }]), 'unknown');
  for (const value of [null, {}, [], [{ type: 'password', userCredentialMetadatas: [] }], [{ type: 'otp' }], [{ type: 'otp', userCredentialMetadatas: 'x' }], 'otp']) {
    assert.equal(twoStepFromCredentials(value), 'unknown');
  }
});

test('the check uses the person\'s own token, refuses redirects and never guesses', async () => {
  let seen: { url: string; init?: RequestInit } | null = null;
  const off = await checkTwoStepSignIn('https://iam.example.test/realms/r/', 'token-1', async (url, init) => {
    seen = { url: String(url), init }; return Response.json([{ type: 'otp', userCredentialMetadatas: [] }]);
  });
  assert.equal(off, 'off');
  assert.equal(seen!.url, 'https://iam.example.test/realms/r/account/credentials');
  assert.equal(new Headers(seen!.init!.headers).get('authorization'), 'Bearer token-1');
  assert.equal(seen!.init!.redirect, 'error');
  assert.equal(await checkTwoStepSignIn('https://iam.example.test', null, async () => { throw new Error('no call'); }), 'unknown');
  assert.equal(await checkTwoStepSignIn('https://iam.example.test', 't', async () => new Response('', { status: 401 })), 'unknown');
  assert.equal(await checkTwoStepSignIn('https://iam.example.test', 't', async () => { throw new Error('down'); }), 'unknown');
  assert.equal(await checkTwoStepSignIn('https://iam.example.test', 't', async () => new Response('not json')), 'unknown');
});

test('the reminder shows only after an "off" sign-in and not while "Remind me later" lasts', async () => withEnv(async () => {
  assert.equal(shouldPromptTwoStep('off', undefined), true);
  assert.equal(shouldPromptTwoStep('off', 'yes'), false);
  assert.equal(shouldPromptTwoStep(undefined, undefined), false);
  assert.equal(shouldPromptTwoStep('on', undefined), false);
  // A greeting rides along only as a checked first name.
  assert.equal(greetingName('Jane Love'), 'Jane'); assert.equal(greetingName('  Ama  '), 'Ama'); assert.equal(greetingName("O'Neil-Ba"), "O'Neil-Ba");
  for (const bad of ['<b>', 'J4ne', '', 'x'.repeat(41), 42, null]) assert.equal(greetingName(bad), null);
  const named = `off.${Buffer.from('Jane').toString('base64url')}`;
  assert.equal(shouldPromptTwoStep(named, undefined), true); assert.equal(twoStepGreeting(named), 'Jane');
  assert.equal(twoStepGreeting('off'), null); assert.equal(twoStepGreeting(`off.${Buffer.from('<b>').toString('base64url')}`), null);
  assert.equal(shouldPromptTwoStep('off.!!', undefined), false); assert.equal(twoStepGreeting('on'), null);
  const set: Array<[string, string, Record<string, unknown>]> = [];
  const response = { cookies: { set: (name: string, value: string, options: Record<string, unknown>) => { set.push([name, value, options]); } } };
  rememberTwoStep(response, 'off', 100); rememberTwoStep(response, 'on', 100); rememberTwoStep(response, 'unknown', 100);
  assert.deepEqual(set.map(([, value, options]) => [value, options.maxAge, options.httpOnly]), [['off', 100, true], ['', 0, true], ['', 0, true]]);
  set.length = 0;
  rememberTwoStep(response, 'off', 100, 'Jane Love'); rememberTwoStep(response, 'on', 100, 'Jane'); rememberTwoStep(response, 'off', 100, '<script>');
  assert.deepEqual(set.map(([, value]) => value), [`off.${Buffer.from('Jane').toString('base64url')}`, '', 'off']);
}));

async function withEnv(work: () => Promise<void>) {
  const names = ['WEB_BASE_URL', 'OIDC_ISSUER', 'OIDC_CLIENT_ID', 'SESSION_SECRET'] as const;
  const previous = Object.fromEntries(names.map(name => [name, process.env[name]])), fetcher = globalThis.fetch;
  Object.assign(process.env, { WEB_BASE_URL: 'http://localhost:3000', OIDC_ISSUER: 'https://two.iam.example.test/realms/accesslobby',
    OIDC_CLIENT_ID: 'accesslobby-web', SESSION_SECRET: Buffer.alloc(32, 23).toString('base64url') });
  globalThis.fetch = async () => Response.json({ issuer: process.env.OIDC_ISSUER,
    authorization_endpoint: 'https://two.iam.example.test/auth', token_endpoint: 'https://two.iam.example.test/token',
    jwks_uri: 'https://two.iam.example.test/jwks', end_session_endpoint: 'https://two.iam.example.test/logout' });
  try { await work(); }
  finally {
    globalThis.fetch = fetcher;
    for (const name of names) { if (previous[name] === undefined) delete process.env[name]; else process.env[name] = previous[name]; }
  }
}

test('the setup link starts the engine\'s authenticator-app action and returns to the two-step page', async () => withEnv(async () => {
  const response = await GET(new Request('http://localhost:3000/auth/login?intent=two-step'));
  const destination = new URL(response.headers.get('location')!);
  assert.equal(destination.origin, 'https://two.iam.example.test');
  assert.deepEqual(destination.searchParams.getAll('kc_action'), ['CONFIGURE_TOTP']);
  const flow = await unseal(response.cookies.get('al-flow')!.value);
  assert.equal(flow.returnTo, '/two-step');
  assert.equal(sealedLoginReturn(flow.returnTo), '/two-step');
  assert.match(response.headers.get('set-cookie') ?? '', /Max-Age=300(?:;|$)/);
}));

const laterRequest = (body: string, origin = 'http://localhost:3000') => new Request('http://localhost:3000/two-step/later', {
  method: 'POST', body, headers: { origin, 'content-type': 'application/x-www-form-urlencoded' } });

test('"Remind me later" hides the reminder for 7 days and returns only to an account page or the open invitation', async () => withEnv(async () => {
  const response = await later(laterRequest('returnTo=%2Fapps'));
  assert.equal(response.status, 303);
  assert.equal(response.headers.get('location'), 'http://localhost:3000/apps');
  assert.match(response.headers.get('set-cookie') ?? '', /^al-two-step-later=yes; Path=\/; Max-Age=604800; HttpOnly; SameSite=Lax$/);
  const invitation = '/invitations/11111111-1111-4111-8111-111111111111';
  assert.equal((await later(laterRequest(new URLSearchParams({ returnTo: invitation }).toString()))).headers.get('location'), `http://localhost:3000${invitation}`);
  assert.equal((await later(laterRequest('returnTo=https%3A%2F%2Fevil.example'))).headers.get('location'), 'http://localhost:3000/account');
  // The page the person is on wins over the start of its section, which stays the answer for a page the route does not know.
  const structure = '/organizations/0b8f9a54-3b1c-4a53-9d0e-6d8c1f6f2b11/structure';
  assert.equal((await later(laterRequest(new URLSearchParams({ page: structure, returnTo: '/contexts' }).toString()))).headers.get('location'), `http://localhost:3000${structure}`);
  for (const page of ['https://evil.example', '//evil.example', '/two-step/later', '']) {
    assert.equal((await later(laterRequest(new URLSearchParams({ page, returnTo: '/contexts' }).toString()))).headers.get('location'), 'http://localhost:3000/contexts');
  }
  assert.equal((await later(laterRequest('returnTo=%2Fapps', 'https://evil.example'))).status, 403);
}));
