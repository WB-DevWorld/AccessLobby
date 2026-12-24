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
  let f;
  try {
    f = await notesFixture({ sessionEndRedirect: `http://127.0.0.1:${otherOrigin.address().port}/marker`, receiptVariant: 'valid' });
    const cookie = await f.login('alice');
    const logout = await fetch(`${f.origin}/logout-accesslobby`, { method: 'POST', redirect: 'manual', headers: { cookie, origin: f.origin } });
    assert.equal(logout.status, 303);
    assert.equal(logout.headers.get('location'), '/?error=shared_logout_unavailable');
    assert.equal(requests, 0, 'A different origin cannot supply a shared-session-ending acknowledgement');
    assert.equal((await get(f, '/notes', cookie)).status, 401);
    f.assertPrivate(await logout.text(), cookie);
  } finally { await f?.close(); await new Promise(resolve => otherOrigin.close(resolve)); }
});

test('shared logout requires a completed 200 acknowledgement while retaining absent-only 404 compatibility', async () => {
  for (const sessionEndStatus of [200, 404, 202, 206]) {
    const f = await notesFixture({ sessionEndStatus, receiptVariant: 'valid' });
    try {
      const previous = await f.login('alice');
      const independent = await f.login('bob');
      const logout = await fetch(`${f.origin}/logout`, { method: 'POST', redirect: 'manual',
        headers: { cookie: previous, origin: f.origin, 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ scope: 'all' }) });
      assert.equal(logout.status, 303);
      if (sessionEndStatus === 200 || sessionEndStatus === 404) {
        assert.equal(new URL(logout.headers.get('location')).origin, new URL(f.issuer).origin);
      } else {
        assert.equal(logout.headers.get('location'), '/?error=shared_logout_unavailable',
          'An accepted or partial reply cannot confirm that the shared session ended');
      }
      assert.equal((await get(f, '/notes', previous)).status, 401, 'The captured local session is still retired');
      assert.equal((await get(f, '/notes', independent)).status, 200, 'Another local session remains independent');
      f.assertPrivate(previous, independent, await logout.text());
    } finally { await f.close(); }
  }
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

test('an expired setup response cannot erase a newer account-choice handle on arrival', async () => {
  const f = await notesFixture({ controlledClock: true, receiptVariant: 'absent', tokenSeconds: 1800, expiresIn: 1800 });
  try {
    const previous = await f.callback('alice');
    const oldPending = previous.headers.getSetCookie().find(value => value.startsWith('ref-pending=')).split(';')[0];
    await f.advanceClock(301000);
    const expired = await get(f, '/account-choice', oldPending);
    assert.equal(expired.status, 401);
    const fresh = await f.callback('bob');
    const currentPending = fresh.headers.getSetCookie().find(value => value.startsWith('ref-pending=')).split(';')[0];
    assert.equal((await get(f, '/account-choice', applyCookies(currentPending, expired))).status, 200,
      'An older response delivered last must preserve the newer setup cookie');
    assert.equal((await get(f, '/account-choice', oldPending)).status, 401, 'The copied old handle remains expired');
    f.assertPrivate(await expired.text(), oldPending, currentPending);
  } finally { await f.close(); }
});

test('an older callback completion cannot erase a newer in-progress sign-in flow', async () => {
  const f = await notesFixture({ receiptVariant: 'valid' });
  const pause = f.pauseEntryCheck(1);
  try {
    const oldFlow = await f.beginCallback('alice');
    const completing = fetch(oldFlow.url, { redirect: 'manual', headers: { cookie: oldFlow.cookie } });
    await pause.whenEntered;
    const freshFlow = await f.beginCallback('bob');
    pause.release();
    const older = await completing;
    assert.equal(older.status, 303);
    const fresh = await fetch(freshFlow.url, { redirect: 'manual', headers: { cookie: applyCookies(freshFlow.cookie, older) } });
    assert.equal(fresh.status, 303, 'The newer one-shot flow must remain usable after the older callback completes');
    assert.equal(fresh.headers.get('location'), '/account-choice');
    assert.equal((await fetch(oldFlow.url, { redirect: 'manual', headers: { cookie: oldFlow.cookie } })).status, 400,
      'Retaining an opaque cookie must not revive its consumed server-side flow');
    f.assertPrivate(await fresh.text());
  } finally { pause.release(); await f.close(); }
});

test('a rejected callback response cannot erase a separately started sign-in flow', async () => {
  const f = await notesFixture({ receiptVariant: 'valid' });
  try {
    const oldFlow = await f.beginCallback('alice');
    const rejectedUrl = new URL(oldFlow.url); rejectedUrl.searchParams.set('state', 'wrong-state');
    const rejected = await fetch(rejectedUrl, { redirect: 'manual', headers: { cookie: oldFlow.cookie } });
    assert.equal(rejected.status, 400);
    const freshFlow = await f.beginCallback('bob');
    const fresh = await fetch(freshFlow.url, { redirect: 'manual', headers: { cookie: applyCookies(freshFlow.cookie, rejected) } });
    assert.equal(fresh.status, 303);
    assert.equal((await fetch(oldFlow.url, { redirect: 'manual', headers: { cookie: oldFlow.cookie } })).status, 400);
    f.assertPrivate(await rejected.text());
  } finally { await f.close(); }
});

test('a delayed account-creation response cannot erase a newer account-choice handle', async () => {
  const f = await notesFixture({ receiptVariant: 'valid' });
  let pause;
  try {
    const previous = await f.callback('alice');
    const oldPending = previous.headers.getSetCookie().find(value => value.startsWith('ref-pending=')).split(';')[0];
    pause = f.pauseEntryCheck(f.entryChecks + 1);
    const completing = fetch(`${f.origin}/join`, { method: 'POST', redirect: 'manual', headers: { cookie: oldPending, origin: f.origin } });
    await pause.whenEntered;
    const fresh = await f.callback('bob');
    const currentPending = fresh.headers.getSetCookie().find(value => value.startsWith('ref-pending=')).split(';')[0];
    pause.release();
    const older = await completing;
    assert.equal(older.status, 303);
    assert.equal((await get(f, '/account-choice', applyCookies(currentPending, older))).status, 200);
    assert.equal((await get(f, '/account-choice', oldPending)).status, 401, 'The completed setup handle stays consumed');
    f.assertPrivate(oldPending, currentPending);
  } finally { pause?.release(); await f.close(); }
});
