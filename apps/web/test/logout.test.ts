import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NextRequest } from 'next/server';
import { POST } from '../app/auth/logout/route';
import { sealUntil } from '../lib/oidc';
import { peerSessionContract, protectedWebSession, webReceiptSessionContract, webSessionPayload, type SessionReceipt } from '../lib/session-receipt';

test('local sign-out clears only web cookies; invalid or cross-origin requests do not sign out', async () => {
  const prior = process.env.WEB_BASE_URL;
  process.env.WEB_BASE_URL = 'http://localhost:3000';
  const form = (scope: string, origin = 'http://localhost:3000') => new NextRequest('http://localhost:3000/auth/logout', {
    method: 'POST', headers: { origin, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ scope }).toString()
  });
  try {
    assert.equal((await POST(form('current', 'http://attacker.test'))).status, 403);
    assert.equal((await POST(form('bad'))).status, 400);
    const response = await POST(form('current'));
    assert.equal(response.status, 303);
    assert.equal(response.headers.get('location'), 'http://localhost:3000/');
    assert.match(response.headers.get('set-cookie') ?? '', /al-session=;/);
  } finally {
    if (prior === undefined) delete process.env.WEB_BASE_URL;
    else process.env.WEB_BASE_URL = prior;
  }
});

test('explicit shared logout normalizes nested receipt and historical sessions without a status read or malformed fallback', async () => {
  const keys = ['WEB_BASE_URL', 'OIDC_ISSUER', 'OIDC_CLIENT_ID', 'SESSION_SECRET', 'API_INTERNAL_URL'] as const;
  const previous = Object.fromEntries(keys.map(key => [key, process.env[key]])), oldFetch = globalThis.fetch;
  process.env.WEB_BASE_URL = 'http://localhost:3000'; process.env.OIDC_ISSUER = 'https://iam.example.test/realms/accesslobby';
  process.env.OIDC_CLIENT_ID = 'accesslobby-web'; process.env.SESSION_SECRET = Buffer.alloc(32, 12).toString('base64url');
  process.env.API_INTERNAL_URL = 'http://api';
  const now = Math.floor(Date.now() / 1000);
  const peer: SessionReceipt = { contract: peerSessionContract, receipt: 'J'.repeat(43), expiresAt: now + 300,
    checkAfterSeconds: 30, offlineGraceSeconds: 90 };
  const markers: string[] = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith('/.well-known/openid-configuration')) return Response.json({ issuer: process.env.OIDC_ISSUER,
      authorization_endpoint: 'https://iam.example.test/auth', token_endpoint: 'https://iam.example.test/token',
      jwks_uri: 'https://iam.example.test/jwks', end_session_endpoint: 'https://iam.example.test/logout' });
    assert.equal(url, 'http://api/v1/session/end'); assert.equal(init?.method, 'POST'); assert.equal(init.body, undefined);
    markers.push((init.headers as Record<string, string>).authorization);
    return Response.json({ contract: 'accesslobby.browser-session.v0.1', ended: true });
  }) as typeof fetch;
  const request = (cookie: string) => new NextRequest('http://localhost:3000/auth/logout', {
    method: 'POST', headers: { origin: 'http://localhost:3000', 'content-type': 'application/x-www-form-urlencoded', cookie: `al-session=${cookie}` },
    body: 'scope=all',
  });
  try {
    for (const payload of [webSessionPayload('nested-token', peer, now), webSessionPayload('legacy-token')]) {
      const response = await POST(request(await sealUntil(payload, now + 300)));
      assert.equal(new URL(response.headers.get('location')!).origin, 'https://iam.example.test');
      assert.match(response.headers.get('set-cookie') ?? '', /al-session=;/);
    }
    assert.deepEqual(markers, ['Bearer nested-token', 'Bearer legacy-token']);
    for (const receiptSession of [null, { contract: webReceiptSessionContract, accessToken: 'nested-token' },
      { contract: 'unsupported-version', accessToken: 'nested-token', peerSession: peer, receiptCheckedAt: now }]) {
      const response = await POST(request(await sealUntil({ receiptSession, accessToken: 'must-not-fallback' }, now + 300)));
      assert.equal(response.headers.get('location'), 'http://localhost:3000/?error=shared_logout_unavailable');
      assert.match(response.headers.get('set-cookie') ?? '', /al-session=;/);
    }
    assert.deepEqual(markers, ['Bearer nested-token', 'Bearer legacy-token']);
  } finally {
    globalThis.fetch = oldFetch;
    for (const key of keys) { if (previous[key] === undefined) delete process.env[key]; else process.env[key] = previous[key]; }
  }
});

test('shared sign-out redirects to issuer only after explicit choice', async () => {
  const previous = { origin: process.env.WEB_BASE_URL, issuer: process.env.OIDC_ISSUER,
    client: process.env.OIDC_CLIENT_ID, fetch: globalThis.fetch };
  process.env.WEB_BASE_URL = 'http://localhost:3000';
  process.env.OIDC_ISSUER = 'https://iam.example.test/realms/accesslobby';
  process.env.OIDC_CLIENT_ID = 'accesslobby-web';
  globalThis.fetch = async () => new Response(JSON.stringify({
    issuer: process.env.OIDC_ISSUER,
    authorization_endpoint: 'https://iam.example.test/auth',
    token_endpoint: 'https://iam.example.test/token',
    jwks_uri: 'https://iam.example.test/jwks',
    end_session_endpoint: 'https://iam.example.test/logout'
  }), { status: 200 });
  try {
    const request = new NextRequest('http://localhost:3000/auth/logout', {
      method: 'POST', headers: { origin: 'http://localhost:3000', 'content-type': 'application/x-www-form-urlencoded' },
      body: 'scope=all'
    });
    const response = await POST(request);
    const destination = new URL(response.headers.get('location')!);
    assert.equal(response.status, 303);
    assert.equal(destination.origin, 'https://iam.example.test');
    assert.equal(destination.searchParams.get('client_id'), 'accesslobby-web');
  } finally {
    globalThis.fetch = previous.fetch;
    for (const [name, value] of [['WEB_BASE_URL', previous.origin], ['OIDC_ISSUER', previous.issuer], ['OIDC_CLIENT_ID', previous.client]] as const) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
  }
});

test('signing out here ends a copied cookie at once, and leaves other sessions alone', async () => {
  const keys = ['WEB_BASE_URL', 'OIDC_CLIENT_ID', 'SESSION_SECRET', 'API_INTERNAL_URL'] as const;
  const previous = Object.fromEntries(keys.map(key => [key, process.env[key]])), oldFetch = globalThis.fetch;
  process.env.WEB_BASE_URL = 'http://localhost:3000'; process.env.OIDC_CLIENT_ID = 'accesslobby-web';
  process.env.SESSION_SECRET = Buffer.alloc(32, 12).toString('base64url'); process.env.API_INTERNAL_URL = 'http://api';
  const now = Math.floor(Date.now() / 1000);
  const peer = (letter: string): SessionReceipt => ({ contract: peerSessionContract, receipt: letter.repeat(43), expiresAt: now + 300,
    checkAfterSeconds: 30, offlineGraceSeconds: 90 });
  let statusReads = 0;
  globalThis.fetch = (async (input: string | URL | Request) => {
    assert.equal(String(input), 'http://api/v1/peer-sessions/status', 'No other call: shared sign-in stays');
    statusReads++;
    return Response.json({ contract: peerSessionContract, active: true, expiresAt: now + 300, checkAfterSeconds: 30 });
  }) as typeof fetch;
  try {
    const cookie = (letter: string) => sealUntil(webSessionPayload('token-' + letter, peer(letter), now), now + 300);
    // One session the server has seen, one it has not, and one that stays signed in.
    const [seen, unseen, other] = [await cookie('M'), await cookie('N'), await cookie('P')];
    for (const value of [seen, other]) assert.equal((await protectedWebSession(value)).state, 'active');
    for (const value of [seen, unseen]) {
      const response = await POST(new NextRequest('http://localhost:3000/auth/logout', { method: 'POST', body: 'scope=current',
        headers: { origin: 'http://localhost:3000', 'content-type': 'application/x-www-form-urlencoded', cookie: `al-session=${value}` } }));
      assert.equal(response.headers.get('location'), 'http://localhost:3000/');
      assert.equal((await protectedWebSession(value)).state, 'signed-out');
    }
    assert.equal((await protectedWebSession(other)).state, 'active');
    assert.equal(statusReads, 2);
  } finally {
    globalThis.fetch = oldFetch;
    for (const key of keys) { if (previous[key] === undefined) delete process.env[key]; else process.env[key] = previous[key]; }
  }
});
