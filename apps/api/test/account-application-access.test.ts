import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { openIsolatedDatabase } from './isolated-database.js';
import { AccountApplicationAccessStore, accountApplicationAccessContract } from '../src/account-application-access.js';
import { OperatorError } from '../src/operators.js';

const denied = (status: number, code: string) => (error: unknown) => error instanceof OperatorError && error.status === status && error.code === code;
async function fixture() {
  const db = await openIsolatedDatabase(), person = randomUUID(), owner = randomUUID(), other = randomUUID();
  await db.pool.query("INSERT INTO persons(id,status) SELECT unnest($1::uuid[]),'active'", [[person, owner, other]]);
  const actor = { issuer: 'https://iam.access.example.test/realms/private', subject: randomUUID(), sid: randomUUID(),
    client: 'accesslobby-web', issuedAt: Math.floor(Date.now() / 1000) - 1, expiresAt: Math.floor(Date.now() / 1000) + 300 };
  await db.pool.query('INSERT INTO iam_subject_links(issuer,subject,person_id) VALUES($1,$2,$3)', [actor.issuer, actor.subject, person]);
  const store = new AccountApplicationAccessStore(db.pool);
  const app = async (n: number, options: { person?: string; status?: string; trust?: string; grant?: string; expiry?: string | null; admission?: string; link?: string; visibility?: string } = {}) => {
    const id = `41111111-0000-4000-8000-${String(n).padStart(12, '0')}`, client = `access-fixture-${n}`;
    await db.pool.query(`INSERT INTO applications(id,client_id,name,owner_person_id,redirect_uri,logout_uri,visibility,admission,status,trust_class,
      activated_at,origin_challenge,origin_verified_at,origin_verified_host)
      VALUES($1,$2,$3,$4,'https://access.example.test/callback','https://access.example.test/',$5,$6,$7,$8,now(),'private-proof',now(),'_accesslobby-verify.access.example.test')`,
    [id, client, `Own grant app ${n}`, owner, options.visibility ?? 'hidden', options.admission ?? 'grant_required', options.status ?? 'active', options.trust ?? 'first_party']);
    if (options.person !== '') await db.pool.query(`INSERT INTO application_grants(application_id,person_id,status,granted_by,expires_at,revoked_at)
      VALUES($1,$2,$3,$4,$5,CASE WHEN $3='revoked' THEN clock_timestamp() ELSE NULL END)`,
    [id, options.person ?? person, options.grant ?? 'active', owner, options.expiry ?? null]);
    if (options.link) await db.pool.query(`INSERT INTO application_launches(application_id,launch_url,revision,updated_by,reference) VALUES($1,$2,1,$3,'access-fixture-link')`, [id, options.link, owner]);
    return { id, client };
  };
  return { ...db, person, owner, other, actor, store, app };
}
async function blockedOn(pool: Awaited<ReturnType<typeof fixture>>['pool'], pid: number) {
  for (let i = 0; i < 200; i++) {
    if ((await pool.query('SELECT 1 FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))', [pid])).rowCount) return;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error('Expected the access read to wait on the controlled app lock');
}

test('my access lists only own explicit assignments, safe current eligibility and eligible launch metadata', async () => {
  const f = await fixture(); try {
    await f.app(1, { link: 'https://access.example.test/open' });
    await f.app(2, { expiry: '2020-01-01T00:00:00Z', link: 'https://access.example.test/expired-secret' });
    await f.app(3, { grant: 'revoked', link: 'https://access.example.test/revoked-secret' });
    await f.app(4, { status: 'suspended', link: 'https://access.example.test/suspended-secret' });
    await f.app(5, { status: 'requested', trust: 'unreviewed', link: 'https://access.example.test/requested-secret' });
    await f.app(6, { person: f.other, link: 'https://access.example.test/foreign-secret' });
    await f.app(7, { person: '', visibility: 'discoverable', admission: 'authenticated_open' });
    await f.app(8, { grant: 'revoked', admission: 'authenticated_open', link: 'https://access.example.test/open-to-signed-in' });
    await f.app(9, { link: 'https://foreign.example.test/unsafe' });
    const result = await f.store.list(f.person, f.actor);
    assert.equal(result.contract, accountApplicationAccessContract); assert.equal(result.grants.length, 7);
    const rows = result.grants;
    assert.equal(rows[0]!.launchUrl, 'https://access.example.test/open'); assert.equal(rows[0]!.admitted, true);
    assert.equal(rows[1]!.grant.status, 'expired'); assert.equal(rows[1]!.reason, 'grant_expired'); assert.equal(rows[1]!.admitted, false);
    assert.equal(rows[2]!.grant.status, 'revoked'); assert.equal(rows[2]!.reason, 'grant_revoked');
    assert.equal(rows[3]!.reason, 'application_unavailable'); assert.equal(rows[4]!.reason, 'application_unavailable');
    assert.equal(rows[5]!.grant.status, 'revoked'); assert.equal(rows[5]!.reason, 'authenticated_open'); assert.equal(rows[5]!.admitted, true);
    assert.equal(rows[5]!.launchUrl, 'https://access.example.test/open-to-signed-in'); assert.equal(rows[6]!.launchUrl, undefined);
    for (const row of rows.slice(1, 5)) assert.equal(row.launchUrl, undefined);
    const json = JSON.stringify(result);
    for (const value of [f.owner, f.other, f.person, f.actor.subject, f.actor.issuer, f.actor.sid, 'private-proof', 'redirect_uri', 'logout_uri',
      'expired-secret', 'revoked-secret', 'suspended-secret', 'requested-secret', 'foreign-secret', 'Own grant app 6', 'Own grant app 7']) assert(!json.includes(value));
    await assert.rejects(f.store.list(f.other, f.actor), denied(401, 'account_unauthorized'));
    assert.deepEqual(Object.keys(rows[0]!.grant).sort(), ['expiresAt', 'grantedAt', 'revokedAt', 'status']);
  } finally { await f.close(); }
});

test('personal grant pagination is bounded and unknown or foreign cursors cannot widen its relation', async () => {
  const f = await fixture(); try {
    for (let i = 0; i < 31; i++) await f.app(i);
    const foreign = await f.app(50, { person: f.other });
    const first = await f.store.list(f.person, f.actor), next = await f.store.list(f.person, f.actor, first.nextCursor);
    assert.equal(first.grants.length, 25); assert.equal(next.grants.length, 6); assert.equal(next.nextCursor, null);
    assert.equal(new Set([...first.grants, ...next.grants].map(row => row.application.id)).size, 31);
    for (const cursor of [null, [], '', ['bad'], 'not-an-id', foreign.id, randomUUID()])
      await assert.rejects(f.store.list(f.person, f.actor, cursor), denied(400, 'invalid_account_application_access_cursor'));
  } finally { await f.close(); }
});

test('queued access reads recheck account cutoff and app state and evaluate expiry after lock waits', async () => {
  const f = await fixture(), blocker = await f.pool.connect(); try {
    const app = await f.app(1, { link: 'https://access.example.test/open' });
    await blocker.query('BEGIN'); const pid = (await blocker.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
    await blocker.query('SELECT id FROM applications WHERE id=$1 FOR UPDATE', [app.id]);
    const delayed = Promise.allSettled([f.store.list(f.person, f.actor)]);
    await blockedOn(f.pool, pid);
    await f.pool.query('UPDATE persons SET session_not_before=$2 WHERE id=$1', [f.person, f.actor.issuedAt + 1]);
    await blocker.query('COMMIT');
    const outcome = (await delayed)[0]!; assert.equal(outcome.status, 'rejected');
    if (outcome.status === 'rejected') assert(denied(401, 'session_ended')(outcome.reason));
    const fresh = { ...f.actor, issuedAt: f.actor.issuedAt + 1 };
    await blocker.query('BEGIN'); await blocker.query('SELECT id FROM applications WHERE id=$1 FOR UPDATE', [app.id]);
    const expiring = f.store.list(f.person, fresh);
    await blockedOn(f.pool, pid);
    await blocker.query("UPDATE application_grants SET expires_at=clock_timestamp()-interval '1 second' WHERE application_id=$1", [app.id]);
    await blocker.query('COMMIT');
    const expired = (await expiring).grants[0]!; assert.equal(expired.grant.status, 'expired'); assert.equal(expired.admitted, false); assert.equal(expired.launchUrl, undefined);
    await blocker.query('BEGIN'); await blocker.query("UPDATE applications SET status='suspended' WHERE id=$1", [app.id]);
    const suspending = f.store.list(f.person, fresh); await blockedOn(f.pool, pid); await blocker.query('COMMIT');
    assert.equal((await suspending).grants[0]!.reason, 'application_unavailable');
  } finally { await blocker.query('ROLLBACK'); blocker.release(); await f.close(); }
});

test('app access requires active current first-party person authentication and checks real deadline passage', async () => {
  const f = await fixture(); try {
    const app = await f.app(1, { link: 'https://access.example.test/open' });
    for (const actor of [{ ...f.actor, sid: undefined }, { ...f.actor, expiresAt: 0 }, { ...f.actor, client: 'another-app' },
      { ...f.actor, subject: 'wrong-subject' }, { ...f.actor, issuer: 'https://foreign.invalid' }]) await assert.rejects(f.store.list(f.person, actor), denied(401, 'account_unauthorized'));
    // Positive admission must not depend on a database round-trip completing
    // within100ms while the rest of the integration suite is running.
    await f.pool.query("UPDATE application_grants SET expires_at=clock_timestamp()+interval '1 hour' WHERE application_id=$1", [app.id]);
    assert.equal((await f.store.list(f.person, f.actor)).grants[0]!.admitted, true);
    await f.pool.query("UPDATE application_grants SET expires_at=clock_timestamp()+interval '100 milliseconds' WHERE application_id=$1", [app.id]);
    await f.pool.query('SELECT pg_sleep(0.15)');
    const elapsed = await f.pool.query('SELECT expires_at <= clock_timestamp() AS expired FROM application_grants WHERE application_id=$1 AND person_id=$2',
      [app.id, f.person]);
    assert.equal(elapsed.rows[0].expired, true, 'The same stored deadline has genuinely passed on the database clock');
    assert.equal((await f.store.list(f.person, f.actor)).grants[0]!.admitted, false);
    await f.pool.query("UPDATE persons SET status='suspended' WHERE id=$1", [f.person]);
    await assert.rejects(f.store.list(f.person, f.actor), denied(403, 'identity_suspended'));
    await f.pool.query("UPDATE persons SET status='active' WHERE id=$1", [f.person]);
    await f.pool.query("INSERT INTO revoked_oidc_sessions(issuer,sid,expires_at) VALUES($1,$2,clock_timestamp()+interval '1 hour')", [f.actor.issuer, f.actor.sid]);
    await assert.rejects(f.store.list(f.person, f.actor), denied(401, 'session_ended'));
  } finally { await f.close(); }
});

test('my access rejects a SID ended during an actual launch metadata table wait after person validation', async () => {
  const f = await fixture(), blocker = await f.pool.connect(); try {
    await f.app(1, { link: 'https://access.example.test/open' });
    await blocker.query('BEGIN'); const pid = (await blocker.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
    await blocker.query('LOCK TABLE application_launches IN ACCESS EXCLUSIVE MODE');
    const queued = Promise.allSettled([f.store.list(f.person, f.actor)]); await blockedOn(f.pool, pid);
    const waiting = (await f.pool.query('SELECT query FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))', [pid])).rows;
    assert(waiting.some(row => row.query.includes('FROM application_launches')));
    await f.pool.query("INSERT INTO revoked_oidc_sessions(issuer,sid,expires_at) VALUES($1,$2,clock_timestamp()+interval '1 hour')", [f.actor.issuer, f.actor.sid]);
    await blocker.query('COMMIT');
    const result = (await queued)[0]!;
    assert.equal(result.status, 'rejected'); if (result.status === 'rejected') assert(denied(401, 'session_ended')(result.reason));
  } finally { await blocker.query('ROLLBACK'); blocker.release(); await f.close(); }
});
