import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { notesFixture } from './notes-fixture.mjs';

const get = (f, path, cookie) => fetch(`${f.origin}${path}`, { redirect: 'manual', headers: { cookie } });

test('admission revoked while a note form is arriving refuses the completed mutation', async () => {
  const f = await notesFixture({ receiptVariant: 'valid', checkAfterSeconds: 30, offlineGraceSeconds: 90 });
  try {
    const cookie = await f.login('alice');
    const before = f.entryChecks;
    let body;
    const incoming = new ReadableStream({ start(controller) { body = controller; } });
    const pending = fetch(`${f.origin}/notes`, { method: 'POST', redirect: 'manual', duplex: 'half',
      headers: { cookie, origin: f.origin, 'content-type': 'application/x-www-form-urlencoded' }, body: incoming });
    body.enqueue(Buffer.from('title=Refused+note&body=Must+not+be+saved'));
    for (let attempt = 0; f.entryChecks === before && attempt < 100; attempt++) await delay(10);
    assert.equal(f.entryChecks, before + 1, 'The initial admission check must complete while the form remains open');
    f.setEntry('revoked');
    body.close();
    const response = await pending;
    assert.equal(response.status, 403);
    const refused = await response.text();
    assert.match(refused, /Your access to this app has not been granted or has ended/);
    assert.equal(response.headers.get('set-cookie'), null);
    f.setEntry('allowed');
    const notes = await get(f, '/notes', cookie);
    assert.equal(notes.status, 200);
    const content = await notes.text();
    assert.doesNotMatch(content, /Refused note|Must not be saved/);
    f.assertPrivate(refused, content, cookie);
  } finally { await f.close(); }
});

test('verified backchannel logout during callback cannot publish a pending account or local session', async () => {
  const f = await notesFixture({ receiptVariant: 'valid' });
  const pause = f.pauseEntryCheck(2);
  try {
    const pending = f.callback('alice');
    await pause.whenEntered;
    const logout = await fetch(`${f.origin}/backchannel-logout`, { method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ logout_token: await f.logoutToken('alice') }) });
    assert.equal(logout.status, 200);
    pause.release();
    const response = await pending;
    assert.equal(response.status, 401);
    const ended = await response.text();
    assert.match(ended, /Sign-in session ended/);
    assert.equal(response.headers.get('location'), null);
    assert.equal(response.headers.get('set-cookie'), null);
    assert.equal((await fetch(`${f.origin}/account-choice`)).status, 401);
    const fresh = await f.callback('alice');
    assert.equal(fresh.status, 303);
    assert.equal(fresh.headers.get('location'), '/account-choice', 'The stopped callback must not have created a local account');
    f.assertPrivate(ended, await fresh.text());
  } finally { pause.release(); await f.close(); }
});

test('matching callback logout also refuses a returning session while retaining the peer-owned account', async () => {
  const f = await notesFixture({ receiptVariant: 'valid' });
  let pause;
  try {
    const previous = await f.login('alice');
    const bob = await f.login('bob');
    pause = f.pauseEntryCheck(f.entryChecks + 2);
    const pending = f.callback('alice');
    await pause.whenEntered;
    const logout = await fetch(`${f.origin}/backchannel-logout`, { method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ logout_token: await f.logoutToken('alice') }) });
    assert.equal(logout.status, 200);
    pause.release();
    const response = await pending;
    assert.equal(response.status, 401);
    assert.equal(response.headers.get('set-cookie'), null);
    assert.equal((await get(f, '/notes', previous)).status, 401);
    assert.equal((await get(f, '/notes', bob)).status, 200);
    const fresh = await f.callback('alice');
    assert.equal(fresh.status, 303);
    assert.equal(fresh.headers.get('location'), '/', 'Sign-out must preserve the existing peer-owned mapping');
    const current = fresh.headers.getSetCookie().find(value => value.startsWith('ref-session=')).split(';')[0];
    assert.equal((await get(f, '/notes', current)).status, 200);
    f.assertPrivate(await response.text(), await fresh.text(), previous, bob, current);
  } finally { pause?.release(); await f.close(); }
});

test('invalid, replayed and unrelated backchannel events cannot stop a fresh callback', async () => {
  const f = await notesFixture({ receiptVariant: 'valid' });
  let pause;
  const logout = token => fetch(`${f.origin}/backchannel-logout`, { method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ logout_token: token }) });
  try {
    const previousEvent = await f.logoutToken('alice');
    assert.equal((await logout(previousEvent)).status, 200);
    pause = f.pauseEntryCheck(2);
    const pending = f.callback('alice');
    await pause.whenEntered;
    assert.equal((await logout('invalid')).status, 400);
    assert.equal((await logout(previousEvent)).status, 400);
    assert.equal((await logout(await f.logoutToken('bob'))).status, 200);
    pause.release();
    const response = await pending;
    assert.equal(response.status, 303);
    assert.equal(response.headers.get('location'), '/account-choice');
    const cookie = response.headers.getSetCookie().find(value => value.startsWith('ref-pending=')).split(';')[0];
    assert.equal((await get(f, '/account-choice', cookie)).status, 200);
    f.assertPrivate(await response.text(), cookie);
  } finally { pause?.release(); await f.close(); }
});
