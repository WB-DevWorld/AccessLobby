import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { NextRequest, NextResponse } from 'next/server';
import ts from 'typescript';
import * as signInActions from '../lib/sign-in-actions';

/** Execute the actual callback with owned issuer/account boundaries. This keeps
 * background requests from touching even the pending browser cookie. Real
 * signed HTTP/token custody is exercised by round16-web-auth-smoke.mjs. */
function callback(options: { pending?: Record<string, unknown>; session?: string; sessionReadable?: boolean } = {}) {
  let cookieReads = 0, exchanges = 0, resolutions = 0;
  const source = readFileSync(new URL('../app/auth/callback/route.ts', import.meta.url), 'utf8');
  const compiled = ts.transpileModule(source, { compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS,
  } }).outputText;
  const exports: { GET?: (request: NextRequest) => Promise<NextResponse> } = {};
  class AccountResolutionError extends Error {}
  vm.runInNewContext(compiled, {
    exports, URL, Date,
    require(name: string) {
      if (name === 'next/server') return { NextResponse };
      if (name === 'next/headers') return { cookies: async () => {
        cookieReads++; return { get: (name: string) => name === 'al-flow' ? { value: 'owned-pending-flow' }
          : options.session ? { value: options.session } : undefined };
      } };
      if (name === '@/lib/contexts') return { contextCookie: () => 'al-context' };
      if (name === '@/lib/auth-return') return { sealedLoginReturn: () => null,
        accountLoginReturn: (value: unknown) => value === '/security' ? value : null };
      if (name === '@/lib/two-step') return { checkTwoStepSignIn: async (issuer: string, token: string) => issuer === 'https://iam.example.test' && token === 'owned-access' ? 'off' : 'unknown',
        rememberTwoStep: (response: NextResponse, state: string) => response.cookies.set('al-two-step', state === 'off' ? 'off' : '', { maxAge: state === 'off' ? 60 : 0 }) };
      if (name === '@/lib/sign-in-actions') return signInActions;
      if (name === '@/lib/remembered-accounts') return { rememberAccount: async () => {}, rememberedAccountsCookie: () => 'al-accounts' };
      if (name === '@/lib/session-receipt') return { webSessionPayload: () => ({ accessToken: 'owned-access' }) };
      if (name === '@/lib/account-merge') return { mergeCookie: () => 'al-merge', closedAccountPage: '/accounts/merge/closed', closedCookieSeconds: 600, readClosedMerge: async () => null };
      if (name === '@/lib/account-landing') return { AccountResolutionError,
        resolveAccountSession: async () => { resolutions++; return { destination: '/account' }; } };
      if (name === '@/lib/oidc') return {
        origin: () => 'http://localhost:3000', issuer: () => 'https://iam.example.test', secureCookie: () => false,
        flowCookie: () => 'al-flow', askedCookie: () => 'al-asked', askedSeconds: 600, sessionCookie: () => 'al-session',
        unseal: async (value: string) => {
          if (value === 'owned-pending-flow') return options.pending ?? { state: 'owned-state', verifier: 'owned-verifier', nonce: 'owned-nonce' };
          if (options.sessionReadable) return { accessToken: 'still-valid' };
          throw new Error('expired');
        },
        sessionCookieSeconds: 2592000, sessionOver: async () => !options.sessionReadable,
        exchange: async () => { exchanges++; return { access_token: 'owned-access', expires_at: Math.floor(Date.now() / 1000) + 300 }; },
        sealUntil: async () => 'owned-new-session',
        clearCookie: (response: NextResponse, name: string) => response.cookies.set(name, '', { maxAge: 0 }),
      };
      throw new Error('Unexpected callback fixture module ' + name);
    },
  });
  return { GET: exports.GET!, observations: () => ({ cookieReads, exchanges, resolutions }) };
}

test('speculative and RSC callbacks leave the pending code, session and challenge for deliberate navigation', async () => {
  const route = callback();
  const headers: Record<string, string>[] = [
    { rsc: '1' }, { 'next-router-prefetch': '1' }, { purpose: 'prefetch' },
    { 'sec-purpose': 'prefetch' }, { 'sec-purpose': 'prefetch;prerender' }, { purpose: 'PREFETCH, prerender' },
  ];
  for (const value of headers) {
    const response = await route.GET(new NextRequest('http://localhost:3000/auth/callback?state=owned-state&code=owned-code', { headers: value }));
    assert.equal(response.status, 204);
    assert.equal(response.headers.get('location'), null);
    assert.equal(response.headers.get('set-cookie'), null);
    assert.equal(await response.text(), '');
    assert.match(response.headers.get('cache-control') ?? '', /private, no-store/);
  }
  assert.deepEqual(route.observations(), { cookieReads: 0, exchanges: 0, resolutions: 0 });
  const response = await route.GET(new NextRequest('http://localhost:3000/auth/callback?state=owned-state&code=owned-code', {
    headers: { 'sec-fetch-dest': 'document', 'sec-fetch-mode': 'navigate' },
  }));
  assert.equal(response.status, 307);
  assert.equal(response.headers.get('location'), 'http://localhost:3000/account');
  assert.equal(response.cookies.get('al-session')?.value, 'owned-new-session');
  // A completed sign-in records whether two-step sign-in is off, with the new token.
  assert.equal(response.cookies.get('al-two-step')?.value, 'off');
  assert.deepEqual(route.observations(), { cookieReads: 1, exchanges: 1, resolutions: 1 });
});

test('HEAD callbacks remain metadata only while an ordinary unlabelled document can finish sign-in', async () => {
  const route = callback();
  const response = await route.GET(new NextRequest('http://localhost:3000/auth/callback?state=owned-state&code=owned-code', { method: 'HEAD' }));
  assert.equal(response.status, 204);
  assert.equal(response.headers.get('set-cookie'), null);
  assert.deepEqual(route.observations(), { cookieReads: 0, exchanges: 0, resolutions: 0 });
  const deliberate = await route.GET(new NextRequest('http://localhost:3000/auth/callback?state=owned-state&code=owned-code'));
  assert.equal(deliberate.status, 307);
  assert.equal(deliberate.cookies.get('al-session')?.value, 'owned-new-session');
  assert.deepEqual(route.observations(), { cookieReads: 1, exchanges: 1, resolutions: 1 });
});

test('a sign-in cookie outlives its token so an expired one can renew silently', async () => {
  const response = await callback().GET(new NextRequest('http://localhost:3000/auth/callback?state=owned-state&code=owned-code'));
  assert.match(response.headers.get('set-cookie') ?? '', /al-session=owned-new-session; Path=\/; Expires=[^;]+; Max-Age=2592000;/);
});

test('a silent renewal the issuer refuses returns to the page and removes only an expired session', async () => {
  const pending = { state: 'owned-state', verifier: 'v', nonce: 'n', renew: true, returnTo: '/security' };
  for (const error of ['login_required', 'interaction_required', 'consent_required']) {
    const route = callback({ pending, session: 'expired-session' });
    const response = await route.GET(new NextRequest(`http://localhost:3000/auth/callback?state=owned-state&error=${error}`));
    assert.equal(response.status, 303);
    assert.equal(response.headers.get('location'), 'http://localhost:3000/security');
    assert.equal(response.cookies.get('al-session')?.value, '');
    assert.equal(response.cookies.get('al-flow')?.value, '');
    assert.equal(route.observations().exchanges, 0);
  }
  // A sign-in that finished meanwhile is kept.
  const kept = await callback({ pending, session: 'fresh-session', sessionReadable: true })
    .GET(new NextRequest('http://localhost:3000/auth/callback?state=owned-state&error=login_required'));
  assert.equal(kept.headers.get('location'), 'http://localhost:3000/security');
  assert.equal(kept.cookies.get('al-session'), undefined);
  // A wrong state, an ordinary flow or an unsafe return path is an ordinary failure.
  for (const [flow, query] of [[pending, 'state=other&error=login_required'],
    [{ ...pending, renew: undefined }, 'state=owned-state&error=login_required'],
    [{ ...pending, returnTo: 'https://evil.example/' }, 'state=owned-state&error=login_required']] as const) {
    const response = await callback({ pending: flow as Record<string, unknown>, session: 'expired-session' })
      .GET(new NextRequest(`http://localhost:3000/auth/callback?${query}`));
    assert.equal(response.headers.get('location'), 'http://localhost:3000/?error=login_failed');
    assert.equal(response.cookies.get('al-session'), undefined);
  }
});
