import assert from 'node:assert/strict';
import test from 'node:test';
import { EncryptJWT } from 'jose';
import { NextRequest } from 'next/server';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import nextConfig from '../next.config';
import { POST as logout } from '../app/auth/logout/route';
import { readFileSync } from 'node:fs';
import { HomeNotice } from '../components/home-notice';
import { SignedOutSignOut, SignOutChoices } from '../components/sign-out-choices';
import { handleApplicationGrantsExport } from '../lib/application-grants';
import { actionNotSavedPath, consoleLoginHref, loginHref, loginReturnDestination } from '../lib/auth-return';
import { handleContextAction } from '../lib/context-action';
import { contentSecurityPolicy, strictTransportSecurity } from '../lib/security-headers';
import { proxy } from '../proxy';

const app = 'ab79d26a-a981-436f-ac24-27efc10f7af5';
const keys = ['WEB_BASE_URL', 'OIDC_ISSUER', 'OIDC_CLIENT_ID', 'SESSION_SECRET', 'API_INTERNAL_URL', 'NODE_ENV'] as const;
async function withEnvironment(values: Partial<Record<typeof keys[number], string>>, run: () => Promise<void>) {
  const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  const oldFetch = globalThis.fetch;
  const env = process.env as Record<string, string | undefined>;
  for (const key of keys) { if (values[key] === undefined) delete env[key]; else env[key] = values[key]; }
  try { await run(); } finally {
    globalThis.fetch = oldFetch;
    for (const key of keys) { if (previous[key] === undefined) delete env[key]; else env[key] = previous[key]; }
  }
}
const secret = Buffer.alloc(32, 44);
const base = { WEB_BASE_URL: 'http://localhost:3000', OIDC_ISSUER: 'https://iam.example.test/realms/accesslobby',
  OIDC_CLIENT_ID: 'accesslobby-web', SESSION_SECRET: secret.toString('base64url'), API_INTERNAL_URL: 'http://api' };
const discovery = () => Response.json({ issuer: base.OIDC_ISSUER, authorization_endpoint: 'https://iam.example.test/auth',
  token_endpoint: 'https://iam.example.test/token', jwks_uri: 'https://iam.example.test/jwks', end_session_endpoint: 'https://iam.example.test/logout' });

test('signed-out /sign-out still offers shared sign-out in this browser without a sign-in gate', () => {
  const page = renderToStaticMarkup(createElement(SignedOutSignOut));
  assert.match(page, /<h1>Sign out of shared sign-in<\/h1>/);
  assert.doesNotMatch(page, /Sign in to continue/);
  assert.match(page, /action="\/auth\/logout"/); assert.match(page, /method="post"/);
  assert.match(page, /name="scope" value="all"/); assert.doesNotMatch(page, /value="current"/);
  assert.match(page, />Sign out of AccessLobby and supported apps</);
  assert.match(page, /in this browser/); assert.match(page, /does not sign you out on every device/);
  const choices = renderToStaticMarkup(createElement(SignOutChoices));
  assert.match(choices, /value="current"/); assert.match(choices, /value="all"/);
});

test('shared sign-out reaches RP-initiated logout when the web cookie expired or cannot be read, and the retry works', async () => {
  await withEnvironment(base, async () => {
    const calls: string[] = [];
    globalThis.fetch = (async (input: string | URL | Request) => {
      calls.push(String(input));
      if (String(input).endsWith('/.well-known/openid-configuration')) return discovery();
      throw new Error('No marker without a usable bearer');
    }) as typeof fetch;
    const now = Math.floor(Date.now() / 1000);
    const expired = await new EncryptJWT({ accessToken: 'expired-server-only-token' }).setProtectedHeader({ alg: 'dir', enc: 'A256GCM' })
      .setIssuedAt(now - 900).setExpirationTime(now - 60).encrypt(secret);
    const request = (cookie?: string, origin = 'http://localhost:3000') => new NextRequest('http://localhost:3000/auth/logout', {
      method: 'POST', body: 'scope=all', headers: { origin, 'content-type': 'application/x-www-form-urlencoded',
        ...(cookie ? { cookie: `al-session=${cookie}; al-context=old` } : {}) } });
    assert.equal((await logout(request(expired, 'https://attacker.example'))).status, 403, 'CSRF origin check remains first');
    const justExpired = await new EncryptJWT({ accessToken: 'expired-server-only-token' }).setProtectedHeader({ alg: 'dir', enc: 'A256GCM' })
      .setIssuedAt(now - 900).setExpirationTime(now - 1).encrypt(secret);
    for (const cookie of [expired, justExpired, 'not-an-encrypted-session', undefined]) {
      const response = await logout(request(cookie));
      assert.equal(response.status, 303);
      const destination = new URL(response.headers.get('location')!);
      assert.equal(destination.href.split('?')[0], 'https://iam.example.test/logout');
      assert.equal(destination.searchParams.get('client_id'), 'accesslobby-web');
      assert.equal(destination.searchParams.get('post_logout_redirect_uri'), 'http://localhost:3000');
      assert.equal(destination.searchParams.has('id_token_hint'), false);
      assert.match(response.headers.get('set-cookie') ?? '', /al-session=;/);
    }
    assert(calls.every(url => url.endsWith('/.well-known/openid-configuration')), 'No marker request without a usable bearer');
    // The issuer outage path is retryable: the cleared browser posts again without a cookie.
    globalThis.fetch = (async () => new Response('', { status: 503 })) as typeof fetch;
    assert.equal((await logout(request(expired))).headers.get('location'), 'http://localhost:3000/?error=shared_logout_unavailable');
    globalThis.fetch = (async () => discovery()) as typeof fetch;
    assert.equal(new URL((await logout(request())).headers.get('location')!).origin, 'https://iam.example.test');
  });
});

test('home explains ended sessions and unsaved changes, and offers retry for shared sign-out', () => {
  const render = (props: Record<string, unknown>) => renderToStaticMarkup(createElement(HomeNotice, props));
  // A plain retry would return the same ended sign-in, so only the password route is offered.
  const endedSignIn = render({ error: 'sign_in_ended' });
  assert.match(endedSignIn, /href="\/auth\/login\?intent=switch"/);
  assert.doesNotMatch(endedSignIn, /href="\/auth\/login"/);
  const ended = render({ notice: 'session_ended' });
  assert.match(ended, /role="alert"/); assert.match(ended, /Your session ended/);
  assert.match(ended, /href="\/auth\/login"/); assert.match(ended, /href="\/sign-out"/);
  const unsaved = render({ notice: 'action_not_saved', returnTo: `/organizations/${app}` });
  assert.match(unsaved, /Your change was not saved/); assert.match(unsaved, /repeat the change/);
  assert.match(unsaved, new RegExp(`href="/auth/login\\?returnTo=%2Forganizations%2F${app}"`));
  assert.match(unsaved, /Sign in and return to the organization page/); assert.doesNotMatch(unsaved, new RegExp(`>[^<]*${app}`));
  const console = render({ notice: 'action_not_saved', returnTo: '/admin/people' });
  assert.match(console, /href="\/auth\/login\?returnTo=%2Fadmin%2Fpeople"/); assert.match(console, /the operator console/);
  for (const returnTo of ['https://attacker.example', '/security/action', '/admin/audit/export', ['/account', '/account']]) {
    const page = render({ notice: 'action_not_saved', returnTo });
    assert.match(page, /href="\/auth\/login"/); assert.doesNotMatch(page, /attacker|returnTo/);
  }
  const retry = render({ error: 'shared_logout_unavailable' });
  assert.match(retry, /action="\/auth\/logout"/); assert.match(retry, /name="scope" value="all"/);
  for (const props of [{}, { notice: 'constructor' }, { error: '__proto__' }, { notice: ['session_ended', 'session_ended'] }]) assert.equal(render(props), '');
});

test('expired forms return to a GET page through an explicit not-saved notice and never replay', async () => {
  assert.equal(actionNotSavedPath('/contexts'), '/?notice=action_not_saved&returnTo=%2Fcontexts');
  assert.equal(actionNotSavedPath('/admin/applications?q=x'), '/?notice=action_not_saved');
  assert.equal(loginHref('/admin/activations'), '/auth/login?returnTo=%2Fadmin%2Factivations');
  assert.equal(loginHref('//attacker.example'), '/auth/login');
  assert.equal(loginReturnDestination(`/invitations/${app}`), 'the invitation');
  let calls = 0;
  const api = async () => { calls++; throw new Error('Must not act'); };
  const origin = 'https://accesslobby.example.test';
  const post = (body: string) => new Request(origin + '/contexts/action', { method: 'POST', body,
    headers: { origin, 'content-type': 'application/x-www-form-urlencoded' } });
  const response = await handleContextAction(post('intent=create&name=Example'), origin, { getIdentity: async () => ({ state: 'signed-out' }), api,
    select: async () => { calls++; return new Response(null); } });
  assert.equal(response.status, 303); assert.equal(response.headers.get('location'), `${origin}/?notice=action_not_saved&returnTo=%2Fcontexts`);
  assert.match(response.headers.get('cache-control')!, /no-store/); assert.equal(response.headers.get('set-cookie'), null);
  assert.equal(calls, 0);
});

test('operator sign-in links keep the console page they came from', () => {
  assert.equal(consoleLoginHref(`/admin/people/${app}/sessions`), `/auth/login?returnTo=%2Fadmin%2Fpeople%2F${app}%2Fsessions`);
  assert.equal(consoleLoginHref('/admin/audit', true), '/auth/login?intent=switch&returnTo=%2Fadmin%2Faudit');
  for (const invalid of ['/admin/people?q=private', '/admin/audit/export', 'https://attacker.example/admin', undefined]) assert.equal(consoleLoginHref(invalid), '/auth/login');
  assert.equal(consoleLoginHref(undefined, true), '/auth/login?intent=switch');
  const source = readFileSync(new URL('../app/admin/_components.tsx', import.meta.url), 'utf8');
  assert.match(source, /href=\{consoleLoginHref\(returnTo, !signedOut\)\}/);
  assert.doesNotMatch(source, /intent=operator/);
  // Every console page passes its own path to the signed-out gate.
  const pages = ['page.tsx', 'audit/page.tsx', 'people/page.tsx', 'people/[id]/page.tsx', 'people/[id]/sessions/page.tsx',
    'applications/[id]/launch/page.tsx', 'activations/[id]/page.tsx', 'organizations/[id]/page.tsx'];
  for (const page of pages) {
    const text = readFileSync(new URL(`../app/admin/${page}`, import.meta.url), 'utf8');
    assert.doesNotMatch(text, /<AdminAccessState context/, page);
  }
});

test('a failed grants download is a readable private page with a sign-in path back to the app', async () => {
  const response = await handleApplicationGrantsExport(new Request(`https://accesslobby.example.test/apps/manage/${app}/grants/export`), app,
    { getIdentity: async () => ({ state: 'signed-out' }), api: async () => { throw new Error('Must not fetch'); } });
  assert.equal(response.status, 401);
  assert.match(response.headers.get('content-type')!, /^text\/html/); assert.equal(response.headers.get('content-disposition'), null);
  assert.match(response.headers.get('cache-control')!, /private, no-store/); assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  const page = await response.text();
  assert.match(page, /<h1>Sign in to download<\/h1>/);
  assert.match(page, new RegExp(`href="/auth/login\\?returnTo=%2Fapps%2Fmanage%2F${app}"`));
  assert.match(page, new RegExp(`href="/apps/manage/${app}/grants"`)); assert.doesNotMatch(page, /<script|\{"error"/);
});

test('fixed browser security headers apply to every path, with no-referrer on auth routes', async () => {
  const rules = await nextConfig.headers!();
  const all = rules.find(rule => rule.source === '/:path*')!;
  const value = (name: string) => all.headers.find(header => header.key.toLowerCase() === name)?.value;
  assert.equal(value('x-frame-options'), 'DENY');
  assert.equal(value('x-content-type-options'), 'nosniff');
  assert.equal(value('referrer-policy'), 'strict-origin-when-cross-origin');
  assert.match(value('permissions-policy')!, /camera=\(\)/); assert.match(value('permissions-policy')!, /geolocation=\(\)/);
  const auth = rules.findIndex(rule => rule.source === '/auth/:path*' && rule.headers.some(header => header.value === 'no-referrer'));
  assert(auth > rules.indexOf(all), 'The auth Referrer-Policy follows and overrides the global value');
  assert.match(rules.find(rule => rule.source === '/offline.html')!.headers[0]!.value, /default-src 'none'/);
  assert(rules.some(rule => rule.source === '/sign-out' && rule.headers.some(header => /no-store/.test(header.value))));
  assert.equal(rules.some(rule => rule.headers.some(header => /content-security-policy$/i.test(header.key) && rule.source !== '/offline.html')), false,
    'Runtime-dependent headers are set by the proxy');
  // Exactly the files the proxy leaves alone get a fixed HTTPS-only header; documents get theirs from the proxy, once.
  assert.deepEqual(rules.filter(rule => rule.headers.some(header => header.key === 'Strict-Transport-Security' && header.value === 'max-age=31536000')).map(rule => rule.source).sort(),
    ['/_next/image/:path*', '/_next/static/:path*', '/favicon.ico', '/icons/:path*', '/manifest.webmanifest', '/offline.html', '/robots.txt', '/sw.js']);
  const contentType = (source: string) => rules.filter(rule => rule.source === source).flatMap(rule => rule.headers).find(header => header.key === 'Content-Type')?.value;
  assert.equal(contentType('/robots.txt'), 'text/plain; charset=utf-8');
  assert.equal(contentType('/sitemap.xml'), 'application/xml; charset=utf-8');
  assert.equal(contentType('/icons/accesslobby-mark.svg'), 'image/svg+xml; charset=utf-8');
  assert.equal(nextConfig.images?.unoptimized, true, 'No page uses the picture resizer, so its public address stays off');
});

test('proxy sends a fresh nonce CSP to Next.js and the browser, and HSTS only for an HTTPS origin', async () => {
  const policy = contentSecurityPolicy({ nonce: 'AAAAAAAAAAAAAAAAAAAAAA==', issuer: base.OIDC_ISSUER, https: false });
  for (const directive of ["default-src 'self'", "script-src 'self' 'nonce-AAAAAAAAAAAAAAAAAAAAAA==' 'strict-dynamic'", "object-src 'none'",
    "base-uri 'self'", "form-action 'self' https://iam.example.test", "frame-ancestors 'none'", "style-src 'self' 'nonce-AAAAAAAAAAAAAAAAAAAAAA=='"]) {
    assert(policy.split('; ').includes(directive), directive);
  }
  assert.doesNotMatch(policy, /unsafe-inline|unsafe-eval|upgrade-insecure/);
  assert.throws(() => contentSecurityPolicy({ nonce: "x' 'unsafe-inline", https: false }));
  assert.equal(strictTransportSecurity('https://accesslobby.example.test'), 'max-age=31536000');
  assert.equal(strictTransportSecurity('http://localhost:3000'), null); assert.equal(strictTransportSecurity(undefined), null);
  await withEnvironment(base, async () => {
    const first = await proxy(new NextRequest('http://localhost:3000/help'));
    const second = await proxy(new NextRequest('http://localhost:3000/help'));
    const nonce = (response: Response) => /'nonce-([^']+)'/.exec(response.headers.get('content-security-policy') ?? '')?.[1];
    assert(nonce(first) && nonce(second) && nonce(first) !== nonce(second), 'Each document gets a fresh nonce');
    assert.equal(first.headers.get('x-middleware-request-content-security-policy'), first.headers.get('content-security-policy'),
      'Next.js reads the same policy from the request to apply the nonce');
    assert.equal(first.headers.get('strict-transport-security'), null);
    for (const path of ['/_next/static/chunks/app.js', '/sw.js', '/offline.html', '/icons/icon-192.png', '/manifest.webmanifest']) {
      assert.equal((await proxy(new NextRequest('http://localhost:3000' + path))).headers.get('content-security-policy'), null, path);
    }
  });
  await withEnvironment({ ...base, WEB_BASE_URL: 'https://accesslobby.example.test' }, async () => {
    const response = await proxy(new NextRequest('https://accesslobby.example.test/'));
    assert.equal(response.headers.get('strict-transport-security'), 'max-age=31536000');
    assert.match(response.headers.get('content-security-policy')!, /upgrade-insecure-requests/);
    // A protected redirect also carries the policy.
    const denied = await proxy(new NextRequest('https://accesslobby.example.test/admin', { headers: { cookie: '__Host-al-session=not-a-session' } }));
    assert.equal(denied.status, 303); assert.match(denied.headers.get('content-security-policy')!, /frame-ancestors 'none'/);
    assert.equal(denied.headers.get('set-cookie'), null);
  });
});
