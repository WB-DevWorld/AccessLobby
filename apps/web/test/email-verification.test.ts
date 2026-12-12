import assert from 'node:assert/strict';
import test from 'node:test';
import { UnsecuredJWT } from 'jose';
import { GET } from '../app/auth/login/route';
import { sealedLoginReturn } from '../lib/auth-return';
import { emailVerificationFromToken } from '../lib/email-verification';
import { unseal } from '../lib/oidc';

const token = (claims: Record<string, unknown>) => new UnsecuredJWT(claims).encode();

test('only an explicit signed-in claim decides whether a person is asked to verify', () => {
  assert.equal(emailVerificationFromToken(token({ email_verified: true })), 'verified');
  assert.equal(emailVerificationFromToken(token({ email_verified: false })), 'unverified');
  for (const value of [null, '', 'not-a-token', token({}), token({ email_verified: 'false' }), token({ email_verified: 0 })]) {
    assert.equal(emailVerificationFromToken(value), 'unknown');
  }
});

async function withLogin(work: () => Promise<void>) {
  const names = ['WEB_BASE_URL', 'OIDC_ISSUER', 'OIDC_CLIENT_ID', 'SESSION_SECRET', 'PUBLIC_REGISTRATION_ENABLED', 'API_INTERNAL_URL'] as const;
  const previous = Object.fromEntries(names.map(name => [name, process.env[name]])), fetcher = globalThis.fetch;
  Object.assign(process.env, { WEB_BASE_URL: 'http://localhost:3000', OIDC_ISSUER: 'https://verify.iam.example.test/realms/accesslobby',
    OIDC_CLIENT_ID: 'accesslobby-web', SESSION_SECRET: Buffer.alloc(32, 19).toString('base64url'), PUBLIC_REGISTRATION_ENABLED: 'true',
    API_INTERNAL_URL: 'http://api.example.test' });
  globalThis.fetch = async input => String(input) === 'http://api.example.test/v1/public/registration' ? new Response(null, { status: 204 }) : Response.json({ issuer: process.env.OIDC_ISSUER,
    authorization_endpoint: 'https://verify.iam.example.test/auth', token_endpoint: 'https://verify.iam.example.test/token',
    jwks_uri: 'https://verify.iam.example.test/jwks', end_session_endpoint: 'https://verify.iam.example.test/logout' });
  try { await work(); }
  finally {
    globalThis.fetch = fetcher;
    for (const name of names) { if (previous[name] === undefined) delete process.env[name]; else process.env[name] = previous[name]; }
  }
}
const start = (query: string) => GET(new Request(`http://localhost:3000/auth/login${query}`));

test('the verification link starts the engine action and returns to the verification page', async () => withLogin(async () => {
  const response = await start('?intent=verify-email');
  const destination = new URL(response.headers.get('location')!);
  assert.equal(destination.origin, 'https://verify.iam.example.test');
  assert.deepEqual(destination.searchParams.getAll('kc_action'), ['VERIFY_EMAIL']);
  assert.equal(destination.searchParams.get('prompt'), null);
  const flow = await unseal(response.cookies.get('al-flow')!.value);
  assert.equal(flow.returnTo, '/verify-email');
  assert.equal(sealedLoginReturn(flow.returnTo), '/verify-email');
}));

test('a caller cannot choose the engine action', async () => withLogin(async () => {
  for (const query of ['', '?intent=switch', '?kc_action=UPDATE_PASSWORD', '?intent=switch&kc_action=VERIFY_EMAIL']) {
    const destination = new URL((await start(query)).headers.get('location')!);
    assert.equal(destination.searchParams.has('kc_action'), false);
  }
  const refused = await start('?intent=verify-email&returnTo=https%3A%2F%2Fevil.example');
  assert.equal(refused.headers.get('location'), 'http://localhost:3000/?error=login_failed');
}));

test('flows that wait for an email outlive the wait; ordinary sign-in stays short', async () => withLogin(async () => {
  for (const [query, seconds] of [['?intent=verify-email', 1800], ['?intent=register', 1800], ['', 300], ['?intent=switch', 300]] as const) {
    const response = await start(query);
    assert.match(response.headers.get('set-cookie') ?? '', new RegExp(`Max-Age=${seconds}(?:;|$)`));
    const flow = await unseal(response.cookies.get('al-flow')!.value);
    assert.equal(flow.exp! - flow.iat!, seconds);
  }
}));
