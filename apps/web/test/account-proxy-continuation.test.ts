import assert from 'node:assert/strict';
import test from 'node:test';
import { EncryptJWT } from 'jose';
import { NextRequest } from 'next/server';
import { sealUntil, sessionOver } from '../lib/oidc';
import { peerSessionContract, protectedWebSession, webSessionPayload, type SessionReceipt } from '../lib/session-receipt';
import { proxy } from '../proxy';

const pages = ['/account', '/identity', '/contexts', '/apps', '/apps/access', '/apps/connected', '/apps/manage', '/security', '/security/history',
  '/apps/manage/ab79d26a-a981-436f-ac24-27efc10f7af5/grants',
  '/organizations/ab79d26a-a981-436f-ac24-27efc10f7af5', '/apps/manage/ab79d26a-a981-436f-ac24-27efc10f7af5'];
const sessionKey = Buffer.alloc(32, 31);

async function withEnvironment(run: () => Promise<void>) {
  const keys = ['SESSION_SECRET', 'WEB_BASE_URL', 'OIDC_CLIENT_ID', 'API_INTERNAL_URL'] as const;
  const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  const oldFetch = globalThis.fetch;
  process.env.SESSION_SECRET = sessionKey.toString('base64url');
  process.env.WEB_BASE_URL = 'http://localhost:3000'; process.env.OIDC_CLIENT_ID = 'accesslobby-web';
  process.env.API_INTERNAL_URL = 'http://api';
  try { await run(); } finally {
    globalThis.fetch = oldFetch;
    for (const key of keys) { if (previous[key] === undefined) delete process.env[key]; else process.env[key] = previous[key]; }
  }
}

async function expiredCookie() {
  const now = Math.floor(Date.now() / 1000);
  return new EncryptJWT({ accessToken: 'expired-server-only-token' }).setProtectedHeader({ alg: 'dir', enc: 'A256GCM' })
    .setIssuedAt(now - 600).setExpirationTime(now - 10).encrypt(sessionKey);
}
function request(path: string, cookie: string, options: { method?: string; headers?: Record<string, string> } = {}) {
  return new NextRequest(`http://localhost:3000${path}`, { method: options.method ?? 'GET',
    headers: { cookie: `al-session=${cookie}; al-context=keep-context; peer-control=keep-peer`, ...options.headers } });
}
function denied(response: Response) {
  assert.equal(response.status, 303);
  assert.equal(response.headers.get('location'), 'http://localhost:3000/?notice=session_ended');
  assert.equal(response.headers.get('x-middleware-next'), null);
  assert.equal(response.headers.get('set-cookie'), null);
  assert.match(response.headers.get('cache-control') ?? '', /no-store/);
}

test('ordinary finite account GETs with expired or malformed envelopes reach their signed-out page without API or OIDC', async () => {
  await withEnvironment(async () => {
    let calls = 0;
    globalThis.fetch = (async () => { calls++; throw new Error('unexpected_network_request'); }) as typeof fetch;
    const now = Math.floor(Date.now() / 1000);
    const invalidCookies = ['not-an-encrypted-session',
      await sealUntil({ receiptSession: {} }, now + 300),
      await sealUntil({ accessToken: 'mixed-server-only-token', receiptSession: {} }, now + 300)];
    for (const cookie of invalidCookies) {
      assert.deepEqual(await protectedWebSession(cookie), { state: 'signed-out' });
      for (const path of pages) {
        const response = await proxy(request(path, cookie));
        assert.equal(response.status, 200, path);
        assert.equal(response.headers.get('x-middleware-next'), '1', path);
        assert.equal(response.headers.get('location'), null);
        assert.equal(response.headers.get('set-cookie'), null);
        assert.match(response.headers.get('cache-control') ?? '', /no-store/);
        assert.equal(await response.text(), '');
      }
    }
    assert.equal(calls, 0, 'Rendering a signed-out GET must not start OIDC, resolve identity or call an action');
  });
});

test('expired account cookies retain proxy denial for mutations, queries, nested actions, admin and background requests', async () => {
  await withEnvironment(async () => {
    let calls = 0;
    globalThis.fetch = (async () => { calls++; throw new Error('unexpected_network_request'); }) as typeof fetch;
    const cookie = await expiredCookie();
    for (const method of ['HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
      for (const path of ['/security', '/account', pages.at(-1)!]) denied(await proxy(request(path, cookie, { method })));
    }
    for (const path of ['/security?q=Inventory', '/security?after=ab79d26a-a981-436f-ac24-27efc10f7af5', '/security?q=',
      '/security/action', '/security/history/export', '/account/action', '/apps/action', '/apps/manage/action',
      pages.at(-1)! + '/grants/export', pages.at(-2)! + '/invitations/action',
      '/organizations/not-a-uuid', '/admin?x=1', '/admin/audit/export', '/invitations/ab79d26a-a981-436f-ac24-27efc10f7af5',
      '/security/', '/security/history/extra']) denied(await proxy(request(path, cookie)));
    // Public and unrelated paths now pass through the proxy for security headers
    // only. The session gate covers exactly the earlier protected prefixes.
    for (const path of ['/v1/account/sessions', '/accounting', '/', '/help', '/sign-out']) {
      const response = await proxy(request(path, cookie));
      assert.equal(response.headers.get('x-middleware-next'), '1', path); assert.equal(response.headers.get('location'), null);
      assert.match(response.headers.get('content-security-policy') ?? '', /script-src 'self' 'nonce-/);
    }
    const backgroundHeaders: Record<string, string>[] = [{ rsc: '1' }, { 'next-router-prefetch': '1' },
      { purpose: 'prefetch' }, { 'sec-purpose': 'prefetch;prerender' }];
    for (const headers of backgroundHeaders) {
      denied(await proxy(request('/security/history', cookie, { headers })));
    }
    assert.equal(calls, 0);
  });
});

test('valid-envelope receipt denials and outages keep their original response on every resumable account GET', async () => {
  await withEnvironment(async () => {
    const now = Math.floor(Date.now() / 1000);
    let calls = 0;
    const peer = (name: string): SessionReceipt => ({ contract: peerSessionContract, receipt: name.repeat(43),
      expiresAt: now + 300, checkAfterSeconds: 30, offlineGraceSeconds: 90 });
    const inactive = peer('H'), outage = peer('I');
    globalThis.fetch = (async (input, init) => {
      calls++; assert.equal(input, 'http://api/v1/peer-sessions/status');
      const authorization = (init?.headers as Record<string, string>).authorization;
      assert.equal(init?.method, 'POST'); assert.equal(init?.body, undefined);
      if (authorization === `PeerSession ${inactive.receipt}`) return Response.json({ contract: peerSessionContract,
        active: false, expiresAt: inactive.expiresAt, checkAfterSeconds: 30 });
      assert.equal(authorization, `PeerSession ${outage.receipt}`);
      return new Response('', { status: 503 });
    }) as typeof fetch;
    const inactiveCookie = await sealUntil(webSessionPayload('inactive-server-only-token', inactive, now), now + 300);
    const unavailableCookie = await sealUntil(webSessionPayload('unavailable-server-only-token', outage, now - 91), now + 300);
    for (const path of pages) {
      denied(await proxy(request(path, inactiveCookie)));
      const response = await proxy(request(path, unavailableCookie));
      assert.equal(response.status, 503);
      assert.equal(response.headers.get('x-middleware-next'), null);
      assert.equal(response.headers.get('location'), null);
      assert.equal(response.headers.get('set-cookie'), null);
      assert.equal(response.headers.get('retry-after'), '30');
      assert.match(response.headers.get('cache-control') ?? '', /no-store/);
    }
    assert.equal(calls, 2, 'Continuation must not create another status or issuer request');
  });
});

test('an expired authentic envelope renews the sign-in silently on account pages and nowhere else', async () => {
  await withEnvironment(async () => {
    let calls = 0;
    globalThis.fetch = (async () => { calls++; throw new Error('unexpected_network_request'); }) as typeof fetch;
    const cookie = await expiredCookie();
    const navigate = { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' };
    for (const path of pages) {
      // Fetches, iframes and clients that are not a browser navigation keep the signed-out page.
      for (const headers of [{} as Record<string, string>, { 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty' }, { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'iframe' }]) {
        const quiet = await proxy(request(path, cookie, { headers }));
        assert.notEqual(quiet.status, 303, path); assert.equal(quiet.headers.get('location'), null, path);
      }
      const response = await proxy(request(path, cookie, { headers: navigate }));
      assert.equal(response.status, 303, path);
      const location = new URL(response.headers.get('location')!);
      assert.equal(location.origin + location.pathname, 'http://localhost:3000/auth/login', path);
      assert.equal(location.searchParams.get('intent'), 'renew');
      assert.equal(location.searchParams.get('returnTo'), path.toLowerCase());
      assert.equal(response.headers.get('set-cookie'), null);
      assert.match(response.headers.get('cache-control') ?? '', /no-store/);
      // Another sign-in is pending in this browser: never replace its challenge.
      const pending = await proxy(new NextRequest(`http://localhost:3000${path}`,
        { headers: { cookie: `al-session=${cookie}; al-flow=pending`, ...navigate } }));
      assert.equal(pending.status, 200, path); assert.equal(pending.headers.get('x-middleware-next'), '1');
    }
    // Console pages show their own signed-out state, as with no cookie at all.
    for (const path of ['/admin', '/admin/audit', '/admin/activations', '/admin/people/ab79d26a-a981-436f-ac24-27efc10f7af5/sessions']) {
      const response = await proxy(request(path, cookie, { headers: navigate }));
      assert.equal(response.headers.get('x-middleware-next'), '1', path);
      assert.equal(response.headers.get('location'), null);
      assert.match(response.headers.get('cache-control') ?? '', /no-store/);
    }
    assert.equal(calls, 0);
  });
});

test('without a session on this site an existing sign-in is looked for once, and never after signing out here', async () => {
  await withEnvironment(async () => {
    globalThis.fetch = (async () => { throw new Error('unexpected_network_request'); }) as typeof fetch;
    const visit = (path: string, cookie = '', headers: Record<string, string> = { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' }) =>
      proxy(new NextRequest(`http://localhost:3000${path}`, { headers: { ...headers, ...(cookie ? { cookie } : {}) } }));
    for (const path of pages) {
      const first = await visit(path);
      assert.equal(first.status, 303, path);
      const location = new URL(first.headers.get('location')!);
      assert.deepEqual([location.pathname, location.searchParams.get('intent'), location.searchParams.get('returnTo')], ['/auth/login', 'renew', path.toLowerCase()]);
      assert.match(first.headers.get('set-cookie')!, /^al-asked=1;.*Max-Age=600;.*HttpOnly/i);
      for (const cookie of ['al-asked=1', 'al-flow=pending']) assert.equal((await visit(path, cookie)).headers.get('x-middleware-next'), '1', `${path} ${cookie}`);
      assert.equal((await visit(path, '', { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'empty' })).status, 303, 'passed on by the service worker');
      for (const mode of ['same-origin', 'cors']) assert.equal((await visit(path, '', { 'sec-fetch-mode': mode, 'sec-fetch-dest': 'empty' })).headers.get('x-middleware-next'), '1', mode);
      assert.equal((await visit(path, '', {})).headers.get('x-middleware-next'), '1', 'not a browser navigation');
      assert.equal((await visit(path, '', { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-purpose': 'prefetch' })).headers.get('x-middleware-next'), '1');
    }
    for (const path of ['/', '/help', '/admin', '/apps/manage/new?x=1']) assert.equal((await visit(path)).headers.get('x-middleware-next'), '1', path);
  });
});

test('JRN-001: a page opened in the seconds around the end of the token renews instead of asking to sign in', async () => {
  await withEnvironment(async () => {
    const now = Math.floor(Date.now() / 1000), navigate = { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' };
    const ending = (end: number) => new EncryptJWT({ accessToken: 'server-only-token' }).setProtectedHeader({ alg: 'dir', enc: 'A256GCM' })
      .setIssuedAt(now - 900).setExpirationTime(end).encrypt(sessionKey);
    for (const end of [now, now - 2, now - 4]) {
      const response = await proxy(request('/apps', await ending(end), { headers: navigate }));
      assert.equal(new URL(response.headers.get('location')!).searchParams.get('intent'), 'renew', `ended ${now - end} s ago`);
      assert.equal(await sessionOver(await ending(end)), true, 'the callback agrees, so a refused renewal cannot start again');
    }
    assert.equal((await proxy(request('/apps', await ending(now + 60), { headers: navigate }))).headers.get('x-middleware-next'), '1');
    assert.equal(await sessionOver('not-an-encrypted-session'), false);
  });
});

test('JRN-001: a form refused after the sign-in ended names the page to return to, from this website only', async () => {
  await withEnvironment(async () => {
    const cookie = await expiredCookie(), page = '/organizations/ab79d26a-a981-436f-ac24-27efc10f7af5';
    const send = async (referer: string, method = 'POST') => (await proxy(request(`${page}/invitations/action`, cookie, { method, headers: { referer } }))).headers.get('location');
    assert.equal(await send(`http://localhost:3000${page}?notice=anything`), `http://localhost:3000/?${new URLSearchParams({ notice: 'action_not_saved', returnTo: page })}`);
    for (const referer of [`https://attacker.example${page}`, 'http://localhost:3000/unknown', 'not an address', '']) {
      assert.equal(await send(referer), 'http://localhost:3000/?notice=session_ended', referer);
    }
    assert.equal(await send(`http://localhost:3000${page}`, 'DELETE'), 'http://localhost:3000/?notice=session_ended');
  });
});
