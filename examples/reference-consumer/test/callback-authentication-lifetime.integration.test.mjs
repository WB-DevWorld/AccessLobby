import assert from 'node:assert/strict';
import test from 'node:test';
import { notesFixture } from './notes-fixture.mjs';

const get = (f, path, cookie) => fetch(`${f.origin}${path}`, { redirect: 'manual', headers: { cookie } });
const pendingCookie = response => response.headers.getSetCookie().find(value => value.startsWith('ref-pending=')).split(';')[0];
const sessionCookie = response => response.headers.getSetCookie().find(value => value.startsWith('ref-session=')).split(';')[0];
const join = (f, cookie) => fetch(`${f.origin}/join`, { method: 'POST', redirect: 'manual',
  headers: { origin: f.origin, cookie } });

async function callbackAcrossWait(options, elapsed) {
  const f = await notesFixture({ ...options, controlledClock: true });
  const pause = f.pauseEntryCheck(1);
  try {
    const completing = f.callback('alice');
    await pause.whenEntered;
    await f.advanceClock(elapsed);
    pause.release();
    const result = await completing;
    assert.equal(result.status, 401, 'A successful API reply cannot renew exhausted authentication');
    assert.match(await result.clone().text(), /Sign-in session ended/);
    assert.equal(result.headers.get('location'), null);
    assert.equal(result.headers.get('set-cookie'), null, 'No local session or setup handle may be issued');
    f.assertPrivate(await result.text());
  } finally { pause.release(); await f.close(); }
}

test('legacy receipt absence cannot outlive signed access expiry during an awaited admission response', async () => {
  await callbackAcrossWait({ receiptVariant: 'absent', tokenSeconds: 60, idSeconds: 1800, expiresIn: 1800 }, 61000);
});

test('token-response lifetime is consumed during callback work with and without a negotiated receipt', async () => {
  for (const receiptVariant of ['absent', 'valid']) {
    await callbackAcrossWait({ receiptVariant, tokenSeconds: 1800, idSeconds: 1800, expiresIn: 60,
      receiptSeconds: 1800, checkAfterSeconds: 30, offlineGraceSeconds: 90 }, 61000);
  }
});

test('legacy completed sessions stop at signed access expiry while ID-token lifetime stays distinct', async () => {
  const f = await notesFixture({ receiptVariant: 'absent', controlledClock: true,
    tokenSeconds: 60, idSeconds: 30, expiresIn: 1800 });
  try {
    const cookie = await f.login('alice');
    assert.equal((await get(f, '/notes', cookie)).status, 200);
    await f.advanceClock(31000);
    assert.equal((await get(f, '/notes', cookie)).status, 200, 'A verified ID token is not a new shorter access-session policy');
    await f.advanceClock(30000);
    assert.equal((await get(f, '/notes', cookie)).status, 401, 'A copied session handle cannot extend the signed access lifetime');
    f.assertPrivate(cookie);
  } finally { await f.close(); }
});

test('a callback completed before its response deadline preserves only the remaining lifetime', async () => {
  const f = await notesFixture({ receiptVariant: 'absent', controlledClock: true,
    tokenSeconds: 1800, idSeconds: 1800, expiresIn: 60 });
  const pause = f.pauseEntryCheck(1);
  try {
    const completing = f.callback('alice');
    await pause.whenEntered;
    await f.advanceClock(45000);
    pause.release();
    const callback = await completing;
    assert.equal(callback.status, 303);
    const accepted = await join(f, pendingCookie(callback));
    assert.equal(accepted.status, 303);
    const cookie = sessionCookie(accepted);
    assert.equal((await get(f, '/notes', cookie)).status, 200);
    await f.advanceClock(16100);
    assert.equal((await get(f, '/notes', cookie)).status, 401, 'Account choice must not restart the token-response budget');
    f.assertPrivate(cookie);
  } finally { pause.release(); await f.close(); }
});
