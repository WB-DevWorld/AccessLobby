import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { notesFixture } from './notes-fixture.mjs';

const get = (f, path, cookie) => fetch(`${f.origin}${path}`, { redirect: 'manual', headers: { cookie } });
const applyCookies = (cookie, response) => {
  const jar = new Map(cookie.split(';').map(value => value.trim().split('=', 2)));
  for (const value of response.headers.getSetCookie()) {
    const [name, next] = value.split(';')[0].split('=', 2);
    jar.set(name, next);
  }
  return [...jar].map(([name, value]) => `${name}=${value}`).join('; ');
};

test('token exchange refuses a redirect before sending its code and PKCE verifier to another origin', async () => {
  let requests = 0, codeAndVerifierReceived = false;
  const otherOrigin = createServer(async (request, response) => {
    requests++;
    let body = ''; for await (const chunk of request) body += chunk;
    const fields = new URLSearchParams(body);
    codeAndVerifierReceived ||= request.method === 'POST' && fields.has('code') && fields.has('code_verifier');
    response.writeHead(400, { 'content-type': 'application/json' }); response.end('{}');
  });
  otherOrigin.listen(0, '127.0.0.1'); await once(otherOrigin, 'listening');
  try {
    for (const tokenRedirectStatus of [307, 308]) {
      const f = await notesFixture({ tokenRedirect: `http://127.0.0.1:${otherOrigin.address().port}/capture`, tokenRedirectStatus, receiptVariant: 'valid' });
      try {
        const response = await f.callback('alice');
        assert.equal(response.status, 502);
        assert.equal(response.headers.get('set-cookie'), null);
        assert.equal(f.identityRequests, 0);
        assert.equal(requests, 0, `Redirect destination contacted; code and verifier forwarded: ${codeAndVerifierReceived}`);
        f.assertPrivate(await response.text());
      } finally { await f.close(); }
    }
  } finally { await new Promise(resolve => otherOrigin.close(resolve)); }
});

test('a delayed shared logout response cannot erase a newer callback session cookie', async () => {
  const f = await notesFixture({ receiptVariant: 'valid' });
  let pause;
  try {
    const previous = await f.login('alice');
    pause = f.pauseSessionEnd();
    const pendingLogout = fetch(`${f.origin}/logout`, { method: 'POST', redirect: 'manual',
      headers: { cookie: previous, origin: f.origin, 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ scope: 'all' }) });
    await pause.whenEntered;
    const fresh = await f.login('bob');
    assert.equal((await get(f, '/notes', fresh)).status, 200);
    pause.release();
    const logout = await pendingLogout;
    assert.equal(logout.status, 303);
    const browserCookie = applyCookies(fresh, logout);
    const current = await get(f, '/notes', browserCookie);
    assert.equal(current.status, 200, 'Applying the older response must preserve the newer browser authentication');
    assert.equal((await get(f, '/notes', previous)).status, 401);
    f.assertPrivate(await current.text(), previous, fresh);
  } finally { pause?.release(); await f.close(); }
});

test('shared logout marker refuses redirected replies while retiring only the local captured session', async () => {
  let requests = 0;
  const otherOrigin = createServer((request, response) => {
    requests++;
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ contract: 'accesslobby.browser-session.v0.1', ended: true }));
  });
  otherOrigin.listen(0, '127.0.0.1'); await once(otherOrigin, 'listening');
  const f = await notesFixture({ sessionEndRedirect: `http://127.0.0.1:${otherOrigin.address().port}/marker`, receiptVariant: 'valid' });
  try {
    const cookie = await f.login('alice');
    const logout = await fetch(`${f.origin}/logout-accesslobby`, { method: 'POST', redirect: 'manual', headers: { cookie, origin: f.origin } });
    assert.equal(logout.status, 303);
    assert.equal(logout.headers.get('location'), '/?error=shared_logout_unavailable');
    assert.equal(requests, 0, 'A different origin cannot supply a shared-session-ending acknowledgement');
    assert.equal((await get(f, '/notes', cookie)).status, 401);
    f.assertPrivate(await logout.text(), cookie);
  } finally { await f.close(); await new Promise(resolve => otherOrigin.close(resolve)); }
});

test('delayed AccessLobby sign-out preserves newer account setup and retires its captured flow on the server', async () => {
  const f = await notesFixture({ receiptVariant: 'valid' });
  let pause;
  try {
    const previous = await f.login('alice');
    const oldFlow = await f.beginCallback('alice');
    pause = f.pauseSessionEnd();
    const pendingLogout = fetch(`${f.origin}/logout-accesslobby`, { method: 'POST', redirect: 'manual',
      headers: { cookie: `${previous}; ${oldFlow.cookie}`, origin: f.origin } });
    await pause.whenEntered;
    const fresh = await f.callback('bob');
    assert.equal(fresh.headers.get('location'), '/account-choice');
    const pendingCookie = fresh.headers.getSetCookie().find(value => value.startsWith('ref-pending=')).split(';')[0];
    pause.release();
    const logout = await pendingLogout;
    assert.equal(logout.status, 303);
    assert.equal(new URL(logout.headers.get('location')).origin, new URL(f.issuer).origin);
    assert.equal((await get(f, '/account-choice', applyCookies(pendingCookie, logout))).status, 200);
    const oldCallback = await fetch(oldFlow.url, { redirect: 'manual', headers: { cookie: oldFlow.cookie } });
    assert.equal(oldCallback.status, 400, 'Keeping an old browser cookie must not revive a sign-out-cancelled flow');
    assert.equal((await get(f, '/notes', previous)).status, 401);
    f.assertPrivate(await oldCallback.text(), previous, pendingCookie);
  } finally { pause?.release(); await f.close(); }
});

test('AccessLobby sign-out cancels only its matching in-flight callback', async () => {
  const f = await notesFixture({ receiptVariant: 'valid' });
  const pause = f.pauseEntryCheck(2);
  try {
    const flow = await f.beginCallback('alice');
    const pending = fetch(flow.url, { redirect: 'manual', headers: { cookie: flow.cookie } });
    await pause.whenEntered;
    const logout = await fetch(`${f.origin}/logout-accesslobby`, { method: 'POST', redirect: 'manual',
      headers: { cookie: flow.cookie, origin: f.origin } });
    assert.equal(logout.status, 303);
    pause.release();
    const stopped = await pending;
    assert.equal(stopped.status, 401);
    assert.equal(stopped.headers.get('set-cookie'), null);
    const fresh = await f.login('bob');
    assert.equal((await get(f, '/notes', fresh)).status, 200);
    f.assertPrivate(await stopped.text(), fresh);
  } finally { pause.release(); await f.close(); }
});

test('a streamed site-only logout leaves a newer independent sign-in usable', async () => {
  const f = await notesFixture({ receiptVariant: 'valid' });
  let body;
  try {
    const previous = await f.login('alice');
    const incoming = new ReadableStream({ start(controller) { body = controller; } });
    const pendingLogout = fetch(`${f.origin}/logout`, { method: 'POST', redirect: 'manual', duplex: 'half',
      headers: { cookie: previous, origin: f.origin, 'content-type': 'application/x-www-form-urlencoded' }, body: incoming });
    body.enqueue(Buffer.from('scope=cur'));
    const fresh = await f.login('bob');
    body.enqueue(Buffer.from('rent')); body.close(); body = null;
    const logout = await pendingLogout;
    assert.equal(logout.status, 303); assert.equal(logout.headers.get('location'), '/');
    assert.equal((await get(f, '/notes', applyCookies(fresh, logout))).status, 200);
    assert.equal((await get(f, '/notes', previous)).status, 401);
    f.assertPrivate(previous, fresh);
  } finally { body?.close(); await f.close(); }
});
