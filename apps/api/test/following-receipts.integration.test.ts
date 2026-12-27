import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { openIsolatedDatabase } from './isolated-database.js';
import { PeerSessions, PeerSessionError, receiptAbsoluteExpiry, receiptIdleSeconds, receiptMaximumSeconds } from '../src/peer-sessions.js';
import { SessionRevocations } from '../src/logout.js';

const hour = 3600, day = 24 * hour;

test('a following receipt lasts 12 hours from the password, and 12 hours at a time for a remembered device', () => {
  const now = 1_800_000_000, bearer = now + 900;
  assert.equal(receiptAbsoluteExpiry(now, now - 60, bearer), now - 60 + 12 * hour);
  assert.equal(receiptAbsoluteExpiry(now, now - 10 * hour, bearer), now + 2 * hour);
  assert.equal(receiptAbsoluteExpiry(now, now - 3 * day, bearer), now + 12 * hour);
  assert.equal(receiptAbsoluteExpiry(now, now - 30 * day + 5 * hour, bearer), now + 5 * hour);
  // Without a usable sign-in time nothing outlives the token.
  assert.equal(receiptAbsoluteExpiry(now, undefined, bearer), bearer);
  assert.equal(receiptAbsoluteExpiry(now, now + day, bearer), bearer);
});

async function fixture() {
  const db = await openIsolatedDatabase(), person = randomUUID(), now = Math.floor(Date.now() / 1000);
  const actor = { issuer: `https://issuer.example/${randomUUID()}`, subject: randomUUID(), sid: randomUUID(), client: 'wp-following',
    expiresAt: now + 900, issuedAt: now, authTime: now - 5 };
  await db.pool.query("INSERT INTO persons(id,status) VALUES($1,'active')", [person]);
  await db.pool.query('INSERT INTO iam_subject_links(issuer,subject,person_id) VALUES($1,$2,$3)', [actor.issuer, actor.subject, person]);
  const peers = new PeerSessions(db.pool, actor.issuer, async () => true);
  const age = (seconds: number) => db.pool.query(
    "UPDATE peer_session_receipts SET expires_at=expires_at - make_interval(secs => $1)", [seconds]);
  return { ...db, person, actor, peers, now, age };
}

test('activity keeps a following receipt alive past the token, background requests do not, and it never passes 12 hours',
  { skip: !process.env.TEST_DATABASE_URL }, async () => {
    const f = await fixture();
    try {
      const issued = await f.peers.issue(f.actor, f.person, true) as any;
      assert.equal(issued.contract, 'accesslobby.peer-session.v0.2');
      assert.equal(issued.expiresAt, f.actor.authTime + receiptMaximumSeconds);
      assert.equal(issued.idleTimeoutSeconds, receiptIdleSeconds);
      assert(issued.idleExpiresAt > f.actor.expiresAt && issued.idleExpiresAt <= f.now + receiptIdleSeconds + 5);

      // An hour passes without a visit.
      await f.age(hour);
      const background = await f.peers.status(issued.receipt, f.actor.client, undefined, true) as any;
      assert.equal(background.active, true); assert.equal(background.idleExpiresAt, issued.idleExpiresAt - hour);
      const visit = await f.peers.status(issued.receipt, f.actor.client) as any;
      assert.equal(visit.active, true); assert.equal(visit.expiresAt, issued.expiresAt);
      assert(visit.idleExpiresAt >= f.now + receiptIdleSeconds - 1);

      // Near the end, activity stops at the maximum.
      await f.pool.query("UPDATE peer_session_receipts SET expires_at=now()+interval '1 minute', absolute_expires_at=date_trunc('second',now())+interval '10 minutes'");
      const last = await f.peers.status(issued.receipt, f.actor.client) as any;
      assert.equal(last.idleExpiresAt, last.expiresAt);

      // Two hours without a visit end it, and a later check cannot revive it.
      await f.pool.query("UPDATE peer_session_receipts SET expires_at=now()-interval '1 second'");
      for (let i = 0; i < 2; i++) assert.equal((await f.peers.status(issued.receipt, f.actor.client)).active, false);
      await assert.rejects(f.peers.end(issued.receipt, f.actor.client), PeerSessionError);
    } finally { await f.close(); }
  });

test('every ending still stops a following receipt, and simultaneous checks agree',
  { skip: !process.env.TEST_DATABASE_URL }, async () => {
    const f = await fixture();
    try {
      const first = await f.peers.issue(f.actor, f.person, true);
      await f.age(hour);
      const checks = await Promise.all(Array.from({ length: 12 }, () => f.peers.status(first.receipt, f.actor.client)));
      assert(checks.every(row => row.active));
      const other = await f.peers.issue({ ...f.actor, client: 'wp-other' }, f.person, true);
      const ended = await f.peers.end(first.receipt, f.actor.client);
      assert.equal(ended.contract, 'accesslobby.peer-session.v0.2');
      assert.equal((await f.peers.status(other.receipt, 'wp-other')).active, false);
      // The password typed again in the same browser is a new sign-in.
      const again = await f.peers.issue({ ...f.actor, authTime: Math.floor(Date.now() / 1000) + 2 }, f.person, true);
      assert.equal((await f.peers.status(again.receipt, f.actor.client)).active, true);
      await f.pool.query("UPDATE persons SET status='suspended' WHERE id=$1", [f.person]);
      assert.equal((await f.peers.status(again.receipt, f.actor.client)).active, false);
      await f.pool.query("UPDATE persons SET status='active' WHERE id=$1", [f.person]);
      await f.pool.query("UPDATE revoked_oidc_sessions SET ended_at=now()-interval '1 day'");
      assert.equal((await f.peers.status(again.receipt, f.actor.client)).active, true);
      await new SessionRevocations(f.pool).revoke('https://elsewhere.example', f.actor.sid, randomUUID());
      assert.equal((await f.peers.status(again.receipt, f.actor.client)).active, true);
    } finally { await f.close(); }
  });

test('a v0.1 receipt never moves', { skip: !process.env.TEST_DATABASE_URL }, async () => {
  const f = await fixture();
  try {
    const receipt = await f.peers.issue(f.actor, f.person);
    assert.equal(receipt.contract, 'accesslobby.peer-session.v0.1');
    assert.equal(receipt.expiresAt, f.actor.expiresAt);
    await f.age(300);
    const status = await f.peers.status(receipt.receipt, f.actor.client);
    assert.deepEqual(Object.keys(status).sort(), ['active', 'checkAfterSeconds', 'contract', 'expiresAt']);
    assert.equal(status.expiresAt, f.actor.expiresAt - 300);
  } finally { await f.close(); }
});
