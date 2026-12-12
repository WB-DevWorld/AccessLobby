import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openIsolatedDatabase } from './isolated-database.js';
import { logoutEventRetentionSeconds, revocationCleanupBatchSize, revocationMarkerLifetimeSeconds, SessionRevocations } from '../src/logout.js';

test('signed logout event persists revocation and cannot be replayed', { skip: !process.env.TEST_DATABASE_URL }, async () => {
  const { pool, close } = await openIsolatedDatabase();
  const store = new SessionRevocations(pool);
  const issuer = `https://issuer.example/${crypto.randomUUID()}`;
  const sid = crypto.randomUUID();
  try {
    assert.equal(await store.isRevoked(issuer, sid), false);
    assert.equal(await store.revoke(issuer, sid, crypto.randomUUID()), true);
    assert.equal(await store.isRevoked(issuer, sid), true);
    const jti = crypto.randomUUID();
    assert.equal(await store.revoke(issuer, sid, jti), true);
    assert.equal(await store.revoke(issuer, sid, jti), false);
    assert.equal(await store.isRevoked('https://other.example', sid), false);
  } finally { await close(); }
});

test('a revoked session stays revoked, and its event stays a replay, for the full marker window', { skip: !process.env.TEST_DATABASE_URL }, async () => {
  const { pool, close } = await openIsolatedDatabase();
  const store = new SessionRevocations(pool);
  const issuer = `https://issuer.example/${crypto.randomUUID()}`;
  const sid = crypto.randomUUID(), jti = crypto.randomUUID();
  // Simulate elapsed time by moving the stored timestamps back.
  const age = (seconds: number) => pool.query(`UPDATE revoked_oidc_sessions SET expires_at=expires_at-make_interval(secs => $3)
    WHERE issuer=$1 AND sid=$2`, [issuer, sid, seconds]).then(() => pool.query(`UPDATE oidc_logout_events
    SET received_at=received_at-make_interval(secs => $3) WHERE issuer=$1 AND jti=$2`, [issuer, jti, seconds]));
  try {
    assert.equal(await store.revoke(issuer, sid, jti), true);
    const stored = (await pool.query<{ remaining: number }>(`SELECT extract(epoch FROM expires_at-now())::float8 AS remaining
      FROM revoked_oidc_sessions WHERE issuer=$1 AND sid=$2`, [issuer, sid])).rows[0]!;
    assert.ok(Math.abs(stored.remaining - revocationMarkerLifetimeSeconds) < 30, `marker lifetime ${stored.remaining}`);
    assert.ok(revocationMarkerLifetimeSeconds > 30 * 86400, 'longer than a 30-day maximum sign-in');
    // The former two-hour marker would have lapsed here; a long sign-in would revive.
    await age(2 * 3600 + 60);
    assert.equal(await store.isRevoked(issuer, sid), true);
    await age(30 * 86400 - 2 * 3600 - 60 + 1800);
    assert.equal(await store.isRevoked(issuer, sid), true, 'still revoked 30 days and 30 minutes after ending');
    assert.equal(await store.revoke(issuer, sid, jti), false, 'the same event remains a replay while its marker is in force');
    // Other writes clean up only rows outside the window, never this marker or event.
    assert.equal(await store.revoke(issuer, crypto.randomUUID(), crypto.randomUUID()), true);
    assert.equal(await store.isRevoked(issuer, sid), true);
    assert.equal((await pool.query('SELECT 1 FROM oidc_logout_events WHERE issuer=$1 AND jti=$2', [issuer, jti])).rowCount, 1);
    // Past the whole window the marker lapses and a later write removes both rows.
    await age(revocationMarkerLifetimeSeconds - 30 * 86400 - 1800 + 60);
    assert.equal(await store.isRevoked(issuer, sid), false);
    assert.equal(await store.revoke(issuer, crypto.randomUUID(), crypto.randomUUID()), true);
    assert.equal((await pool.query('SELECT 1 FROM revoked_oidc_sessions WHERE issuer=$1 AND sid=$2', [issuer, sid])).rowCount, 0);
    assert.equal((await pool.query('SELECT 1 FROM oidc_logout_events WHERE issuer=$1 AND jti=$2', [issuer, jti])).rowCount, 0);
  } finally { await close(); }
});

test('revocation cleanup is bounded and oldest-first, and an expired event awaiting cleanup counts as new', { skip: !process.env.TEST_DATABASE_URL }, async () => {
  const { pool, close } = await openIsolatedDatabase();
  const store = new SessionRevocations(pool);
  const issuer = `https://issuer.example/${crypto.randomUUID()}`;
  const backlog = revocationCleanupBatchSize * 2 + 7;
  try {
    await pool.query(`INSERT INTO revoked_oidc_sessions(issuer,sid,expires_at)
      SELECT $1,'expired-'||n,now()-make_interval(secs => n) FROM generate_series(1,$2) n`, [issuer, backlog]);
    await pool.query(`INSERT INTO oidc_logout_events(issuer,jti,received_at)
      SELECT $1,'old-'||n,now()-make_interval(secs => $3+n) FROM generate_series(1,$2) n`, [issuer, backlog, logoutEventRetentionSeconds]);
    await pool.query(`INSERT INTO revoked_oidc_sessions(issuer,sid,expires_at) VALUES($1,'current',now()+interval '1 minute')`, [issuer]);
    await pool.query(`INSERT INTO oidc_logout_events(issuer,jti,received_at) VALUES($1,'recent',now()-make_interval(secs => $2-60))`,
      [issuer, logoutEventRetentionSeconds]);
    const counts = async () => (await pool.query<{ markers: number; events: number }>(`SELECT
      (SELECT count(*)::int FROM revoked_oidc_sessions WHERE sid LIKE 'expired-%') AS markers,
      (SELECT count(*)::int FROM oidc_logout_events WHERE jti LIKE 'old-%') AS events`)).rows[0]!;
    assert.equal(await store.revoke(issuer, 'new-session', 'new-event'), true);
    assert.deepEqual(await counts(), { markers: backlog - revocationCleanupBatchSize, events: backlog - revocationCleanupBatchSize });
    // Oldest first: the most expired rows went in the first batch.
    assert.equal((await pool.query(`SELECT 1 FROM revoked_oidc_sessions WHERE sid=$1`, [`expired-${backlog}`])).rowCount, 0);
    assert.equal((await pool.query(`SELECT 1 FROM revoked_oidc_sessions WHERE sid='expired-1'`)).rowCount, 1);
    assert.equal(await store.isRevoked(issuer, 'current'), true);
    assert.equal(await store.revoke(issuer, 'current', 'recent'), false, 'an event inside the window remains a replay');
    // 'old-1' is the newest expired event and is still present after one batch.
    assert.equal((await pool.query(`SELECT 1 FROM oidc_logout_events WHERE jti='old-1'`)).rowCount, 1);
    assert.equal(await store.revoke(issuer, 'stale-replay', 'old-1'), true, 'an event past retention is treated as deleted');
    assert.equal(await store.isRevoked(issuer, 'stale-replay'), true);
    await store.revoke(issuer, crypto.randomUUID(), crypto.randomUUID());
    // Only 'old-1' remains: it was just recorded again as a current event.
    assert.deepEqual(await counts(), { markers: 0, events: 1 });
    assert.equal((await pool.query(`SELECT 1 FROM oidc_logout_events WHERE jti='old-1' AND received_at>now()-interval '1 minute'`)).rowCount, 1);
  } finally { await close(); }
});
