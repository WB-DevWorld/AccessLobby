import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { notesFixture } from './notes-fixture.mjs';

const get = (fixture, path, cookie = '') => fetch(`${fixture.origin}${path}`, { redirect: 'manual', headers: { cookie } });
const post = (fixture, path, cookie, fields = {}) => fetch(`${fixture.origin}${path}`, { method: 'POST', redirect: 'manual',
  headers: { cookie, origin: fixture.origin, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields) });

test('genuine code+PKCE callback negotiates server-private receipts and selectively retires a due session', async () => {
  const f = await notesFixture({ receiptVariant: 'valid' });
  try {
    const first = await f.login('alice'), independent = await f.login('bob');
    assert.equal(f.negotiations, 2);
    assert.equal((await post(f, '/notes', first, { title: 'Private saved note', body: 'Retained through a fresh sign-in.' })).status, 303);
    f.setStatus('ended', 'alice');
    await delay(1100);
    const ended = await get(f, '/notes', first);
    assert.equal(ended.status, 401); assert.equal(ended.headers.get('set-cookie'), null);
    assert.equal((await get(f, '/notes', independent)).status, 200);
    assert.equal((await post(f, '/notes', first, { title: 'Must not save', body: '' })).status, 401);
    f.setStatus('active', 'alice');
    const fresh = await f.login('alice');
    assert.notEqual(first, fresh);
    const notes = await get(f, '/notes', fresh);
    const content = await notes.text(); assert.match(content, /Private saved note/); assert.doesNotMatch(content, /Must not save/);
    assert.equal((await get(f, '/notes', first)).status, 401);
    assert.ok(f.statusChecks >= 2);
    f.assertPrivate(content, first, independent, fresh, JSON.stringify([...ended.headers]));
  } finally { await f.close(); }
});

test('pending local-account setup also reconciles and a retry cannot revive its retired receipt', async () => {
  const f = await notesFixture({ receiptVariant: 'valid' });
  try {
    const callback = await f.callback('alice');
    assert.equal(callback.status, 303); assert.equal(callback.headers.get('location'), '/account-choice');
    const pending = callback.headers.getSetCookie().find(value => value.startsWith('ref-pending=')).split(';')[0];
    f.setStatus('invalid'); await delay(1100);
    const ended = await get(f, '/account-choice', pending);
    assert.equal(ended.status, 401); assert.equal(ended.headers.get('set-cookie'), null);
    f.setStatus('active');
    assert.equal((await post(f, '/join', pending)).status, 401);
    const fresh = await f.login('alice'); assert.equal((await get(f, '/notes', fresh)).status, 200);
    assert.equal((await post(f, '/join', pending)).status, 401);
    f.assertPrivate(pending, fresh, await ended.text());
  } finally { await f.close(); }
});

test('HTTP outage and malformed status consume bounded advertised grace and recover the same cookie', async () => {
  for (const mode of ['unavailable', 'malformed', 'oversized']) {
    const f = await notesFixture({ receiptVariant: 'valid' });
    try {
      const cookie = await f.login('alice'); f.setStatus(mode);
      await delay(1050);
      const grace = await get(f, '/notes', cookie); assert.equal(grace.status, 200);
      await delay(1050);
      const denied = await get(f, '/notes', cookie); assert.equal(denied.status, 503);
      assert.equal(denied.headers.get('set-cookie'), null); assert.doesNotMatch(await denied.text(), /Your notes/);
      f.setStatus('active'); await delay(1050);
      const recovered = await get(f, '/notes', cookie); assert.equal(recovered.status, 200);
      assert.equal(recovered.headers.get('set-cookie'), null);
      f.assertPrivate(cookie, await grace.text(), await recovered.text());
    } finally { await f.close(); }
  }
});

test('a real bounded HTTP timeout crosses grace rather than extending authentication', async () => {
  const f = await notesFixture({ receiptVariant: 'valid' });
  try {
    const cookie = await f.login('alice'); f.setStatus('slow'); await delay(1050);
    const started = Date.now(), response = await get(f, '/notes', cookie);
    assert.equal(response.status, 503); assert.equal(response.headers.get('set-cookie'), null);
    assert.ok(Date.now() - started < 4500, 'Status timeout must bound the request');
    f.setStatus('active');
    const recovered = await get(f, '/notes', cookie); assert.equal(recovered.status, 200);
    f.assertPrivate(cookie, await response.text(), await recovered.text());
  } finally { await f.close(); }
});

test('only absent optional receipt permits older API compatibility; malformed presence never creates a session', async () => {
  for (const receiptVariant of ['absent', 'malformed', 'null']) {
    const f = await notesFixture({ receiptVariant });
    try {
      if (receiptVariant === 'absent') {
        const cookie = await f.login('alice'); f.setStatus('invalid'); await delay(2100);
        const response = await get(f, '/notes', cookie); assert.equal(response.status, 200);
        assert.equal(f.statusChecks, 0); f.assertPrivate(cookie, await response.text());
      } else {
        const response = await f.callback('alice');
        assert.equal(response.status, 502);
        assert.equal(response.headers.get('set-cookie'), null);
        assert.equal((await get(f, '/notes')).status, 401);
        f.assertPrivate(await response.text());
      }
      assert.equal(f.negotiations, 1);
    } finally { await f.close(); }
  }
});

test('receipt association requires the same signed SID in both ID and access tokens', async () => {
  // A different SID fails local token validation (400); a missing SID with a
  // receipt means the IAM client does not put sid in access tokens (setup, 500).
  for (const [accessSid, status] of [['missing', 500], ['different', 400]]) {
    const f = await notesFixture({ receiptVariant: 'valid', accessSid });
    try {
      const response = await f.callback('alice'); assert.equal(response.status, status);
      assert.equal(response.headers.get('set-cookie'), null);
      assert.equal((await get(f, '/notes')).status, 401);
      f.assertPrivate(await response.text());
    } finally { await f.close(); }
  }
});

test('negotiated local sessions expire at actual signed ID/access or receipt expiry despite a larger expires_in', async () => {
  for (const times of [{ tokenSeconds: 4 }, { idSeconds: 4 }, { receiptSeconds: 4 }]) {
    const f = await notesFixture({ receiptVariant: 'valid', ...times, expiresIn: 3600 });
    try {
      const cookie = await f.login('alice'); assert.equal((await get(f, '/notes', cookie)).status, 200);
      await delay(4100);
      const expired = await get(f, '/notes', cookie); assert.equal(expired.status, 401);
      assert.equal(expired.headers.get('set-cookie'), null);
      f.assertPrivate(cookie, await expired.text());
    } finally { await f.close(); }
  }
});
