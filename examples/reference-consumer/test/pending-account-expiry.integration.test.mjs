import assert from 'node:assert/strict';
import test from 'node:test';
import { notesFixture } from './notes-fixture.mjs';

const get = (fixture, path, cookie) => fetch(`${fixture.origin}${path}`, { redirect: 'manual', headers: { cookie } });
const join = (fixture, cookie) => fetch(`${fixture.origin}/join`, { method: 'POST', redirect: 'manual',
  headers: { cookie, origin: fixture.origin } });
const pendingCookie = response => response.headers.getSetCookie().find(value => value.startsWith('ref-pending=')).split(';')[0];
const sessionCookie = response => response.headers.getSetCookie().find(value => value.startsWith('ref-session=')).split(';')[0];
const fixture = receiptVariant => notesFixture({ receiptVariant, controlledClock: true,
  tokenSeconds: 1800, receiptSeconds: 1800, expiresIn: 1800, checkAfterSeconds: 30, offlineGraceSeconds: 90 });

test('a copied setup handle expires after five minutes without shortening a completed app session', async () => {
  for (const receiptVariant of ['absent', 'valid']) {
    const f = await fixture(receiptVariant);
    try {
      const callback = await f.callback('alice');
      assert.equal(callback.status, 303);
      assert.equal(callback.headers.get('location'), '/account-choice');
      assert.match(callback.headers.getSetCookie().find(value => value.startsWith('ref-pending=')), /Max-Age=300/);
      const oldPending = pendingCookie(callback);
      await f.advanceClock(301000);
      const expired = await join(f, oldPending);
      assert.equal(expired.status, 401, 'Replaying the copied handle must not create a local account after its setup window');
      assert.equal(expired.headers.get('location'), null);
      assert.equal((await get(f, '/account-choice', oldPending)).status, 401);
      const fresh = await f.callback('alice');
      assert.equal(fresh.headers.get('location'), '/account-choice', 'The expired setup must not have created an account mapping');
      const accepted = await join(f, pendingCookie(fresh));
      assert.equal(accepted.status, 303);
      const current = sessionCookie(accepted);
      await f.advanceClock(301000);
      assert.equal((await get(f, '/notes', current)).status, 200, 'An explicit completed account keeps its independent authentication lifetime');
      assert.equal((await join(f, oldPending)).status, 401);
      f.assertPrivate(oldPending, current, await expired.text());
    } finally { await f.close(); }
  }
});

test('setup expiry during an awaited admission check refuses account creation at completion', async () => {
  const f = await fixture('valid');
  let pause;
  try {
    const callback = await f.callback('alice');
    const cookie = pendingCookie(callback);
    pause = f.pauseEntryCheck(f.entryChecks + 1);
    const completing = join(f, cookie);
    await pause.whenEntered;
    await f.advanceClock(301000);
    pause.release();
    const expired = await completing;
    assert.equal(expired.status, 401);
    assert.equal(expired.headers.get('location'), null);
    assert.equal(expired.headers.get('set-cookie'), null);
    const fresh = await f.callback('alice');
    assert.equal(fresh.headers.get('location'), '/account-choice');
    assert.equal((await join(f, pendingCookie(fresh))).status, 303);
    f.assertPrivate(cookie, await expired.text());
  } finally { pause?.release(); await f.close(); }
});
