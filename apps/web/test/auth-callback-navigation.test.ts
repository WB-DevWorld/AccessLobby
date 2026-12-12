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
function callback() {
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
        cookieReads++; return { get: () => ({ value: 'owned-pending-flow' }) };
      } };
      if (name === '@/lib/contexts') return { contextCookie: () => 'al-context' };
      if (name === '@/lib/auth-return') return { sealedLoginReturn: () => null };
      if (name === '@/lib/sign-in-actions') return signInActions;
      if (name === '@/lib/session-receipt') return { webSessionPayload: () => ({ accessToken: 'owned-access' }) };
      if (name === '@/lib/account-landing') return { AccountResolutionError,
        resolveAccountSession: async () => { resolutions++; return { destination: '/account' }; } };
      if (name === '@/lib/oidc') return {
        origin: () => 'http://localhost:3000', secureCookie: () => false,
        flowCookie: () => 'al-flow', sessionCookie: () => 'al-session',
        unseal: async () => ({ state: 'owned-state', verifier: 'owned-verifier', nonce: 'owned-nonce' }),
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
