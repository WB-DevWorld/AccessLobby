import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import type { AuthenticatedSubject } from '../src/auth.js';
import { ApplicationError, ApplicationStore } from '../src/applications.js';
import { ApplicationLifecycleStore } from '../src/application-lifecycle.js';
import { ApplicationGrantsStore } from '../src/application-grants.js';
import { openIsolatedDatabase } from './isolated-database.js';
import { OwnedApplicationPageStore } from '../src/owned-application-page.js';
import { OwnerApplicationProgressStore } from '../src/owner-application-progress.js';

/** The private CLI and console refuse to suspend the protected core client.
 * Model a stored-client suspension (for example a direct protected database
 * change) with the same locked registry write the CLI used before. */
async function suspendStoredClient(pool: { connect(): Promise<import('pg').PoolClient> }, id: string, reference: string) {
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    await db.query('SELECT id FROM applications WHERE id=$1 FOR UPDATE', [id]);
    await db.query(`UPDATE applications SET status='suspended',suspended_at=now(),suspension_reference=$2 WHERE id=$1`, [id, reference]);
    await db.query('COMMIT');
  } catch (error) { await db.query('ROLLBACK'); throw error; }
  finally { db.release(); }
}

const fields = { name: 'Production owner fixture', redirectUri: 'https://owner.fixture.invalid/callback',
  logoutUri: 'https://owner.fixture.invalid/', visibility: 'hidden', admission: 'grant_required' };

async function fixture() {
  const f = await openIsolatedDatabase();
  const owner = randomUUID(), target = randomUUID();
  await f.pool.query("INSERT INTO persons(id,status) VALUES($1,'active'),($2,'active')", [owner, target]);
  const auth: AuthenticatedSubject = { issuer: 'https://owner-auth.fixture.invalid', subject: randomUUID(), sid: randomUUID(),
    client: 'accesslobby-web', issuedAt: Math.floor(Date.now() / 1000), expiresAt: Math.floor(Date.now() / 1000) + 300 };
  await f.pool.query('INSERT INTO iam_subject_links(issuer,subject,person_id) VALUES($1,$2,$3)', [auth.issuer, auth.subject, owner]);
  const apps = new ApplicationStore(f.pool, []);
  const app = await apps.request(owner, { ...fields, clientId: `production-${randomUUID()}` });
  return { ...f, owner, target, auth, app, apps, lifecycle: new ApplicationLifecycleStore(f.pool), grants: new ApplicationGrantsStore(f.pool) };
}

async function end(f: Awaited<ReturnType<typeof fixture>>) {
  await f.pool.query(`INSERT INTO revoked_oidc_sessions(issuer,sid,expires_at)
    VALUES($1,$2,clock_timestamp()+interval '5 minutes')`, [f.auth.issuer, f.auth.sid]);
}

async function blocked(f: Awaited<ReturnType<typeof fixture>>, table: string, run: () => Promise<unknown>) {
  assert(['applications', 'application_events', 'application_grants'].includes(table));
  const blocker = await f.pool.connect();
  let held = false;
  let pending: Promise<{ error?: unknown; value?: unknown }> | undefined;
  try {
    const blockerPid = (await blocker.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid;
    await blocker.query('BEGIN'); held = true;
    await blocker.query(`LOCK TABLE ${table} IN ACCESS EXCLUSIVE MODE`);
    pending = run().then(value => ({ value }), error => ({ error }));
    let waiting = false;
    for (let i = 0; i < 200; i++) {
      const found = await f.pool.query(`SELECT 1 FROM pg_stat_activity WHERE datname=current_database()
        AND wait_event_type='Lock' AND query LIKE $1
        AND $2::int=ANY(pg_blocking_pids(pid))`, [`%${table}%`, blockerPid]);
      if (found.rowCount) { waiting = true; break; }
      await delay(5);
    }
    assert.equal(waiting, true, 'owned operation must really wait before termination');
    await end(f);
    await blocker.query('COMMIT'); held = false;
    const result = await pending;
    assert(result.error instanceof ApplicationError && result.error.status === 401 && result.error.code === 'session_ended',
      'ended browser must not complete the queued owner operation');
    assert.equal('value' in result, false);
  } finally {
    if (held) await blocker.query('ROLLBACK');
    await pending;
    blocker.release();
  }
}

test('queued inactive cancellation cannot change state after the owner session ends', async () => {
  const f = await fixture();
  try {
    const hash = (await f.lifecycle.detail(f.owner, f.app.id)).application.configurationHash;
    await blocked(f, 'applications', () => f.lifecycle.cancel(f.owner, f.app.id,
      { expectedConfigurationHash: hash, reference: 'production-stale-cancel' }, f.auth));
    assert.equal((await f.pool.query('SELECT status FROM applications WHERE id=$1', [f.app.id])).rows[0].status, 'requested');
    assert.equal((await f.pool.query('SELECT count(*)::int AS count FROM application_lifecycle_commands')).rows[0].count, 0);
  } finally { await f.close(); }
});

test('request waiting to write its audit event rolls back its application after session ending', async () => {
  const f = await fixture();
  try {
    await blocked(f, 'application_events', () => f.apps.request(f.owner,
      { ...fields, clientId: `late-${randomUUID()}` }, f.auth));
    assert.equal((await f.pool.query('SELECT count(*)::int AS count FROM applications')).rows[0].count, 1);
  } finally { await f.close(); }
});

test('grant waiting to write its audit event rolls back admission after session ending', async () => {
  const f = await fixture();
  try {
    await f.pool.query("UPDATE applications SET status='active',trust_class='first_party',activated_at=now(),origin_verified_at=now() WHERE id=$1", [f.app.id]);
    await blocked(f, 'application_events', () => f.apps.grant(f.owner, f.app.id, f.target, undefined, f.auth));
    assert.equal((await f.pool.query('SELECT count(*)::int AS count FROM application_grants')).rows[0].count, 0);
  } finally { await f.close(); }
});

test('grant list queued on its private rows returns no records after session ending', async () => {
  const f = await fixture();
  try {
    await f.pool.query("UPDATE applications SET status='active',trust_class='first_party',activated_at=now(),origin_verified_at=now() WHERE id=$1", [f.app.id]);
    await f.apps.grant(f.owner, f.app.id, f.target, undefined);
    await blocked(f, 'application_grants', () => f.grants.list(f.owner, f.app.id, undefined, f.auth));
  } finally { await f.close(); }
});

test('DNS proof cannot commit after its owner session ended during the actual lookup', async () => {
  const f = await fixture();
  let release!: () => void;
  let entered!: () => void;
  const lookupEntered = new Promise<void>(resolve => { entered = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  const apps = new ApplicationStore(f.pool, [], async () => {
    entered(); await gate; return [[f.app.originVerificationValue]];
  });
  let pending: Promise<{ error?: unknown; value?: unknown }> | undefined;
  try {
    pending = apps.verifyOrigin(f.owner, f.app.id, f.auth)
      .then((value: unknown) => ({ value }), (error: unknown) => ({ error }));
    await lookupEntered;
    await end(f);
    release();
    const result = await pending;
    assert(result.error instanceof ApplicationError && result.error.status === 401 && result.error.code === 'session_ended');
    const app = (await f.pool.query('SELECT origin_verified_at FROM applications WHERE id=$1', [f.app.id])).rows[0];
    assert.equal(app.origin_verified_at, null);
    assert.equal((await f.pool.query("SELECT count(*)::int AS count FROM application_events WHERE action='application.origin_verified'")).rows[0].count, 0);
  } finally { release(); await pending; await f.close(); }
});

test('all owner mutations and private projections refuse a suspended stored account client', async () => {
  const f = await fixture();
  try {
    const active = await f.apps.request(f.owner, { ...fields, clientId: `granted-${randomUUID()}` });
    await f.pool.query("UPDATE applications SET status='active',trust_class='first_party',activated_at=now(),origin_verified_at=now() WHERE id=$1", [active.id]);
    await f.apps.grant(f.owner, active.id, f.target, undefined);
    const cancelled = await f.apps.request(f.owner, { ...fields, clientId: `cancelled-${randomUUID()}` });
    const cancelledHash = (await f.lifecycle.detail(f.owner, cancelled.id)).application.configurationHash;
    await f.lifecycle.cancel(f.owner, cancelled.id, { expectedConfigurationHash: cancelledHash, reference: 'round17-cancelled-fixture' });
    const resubmitHash = (await f.lifecycle.detail(f.owner, cancelled.id)).application.configurationHash;
    const hash = (await f.lifecycle.detail(f.owner, f.app.id)).application.configurationHash;
    const web = randomUUID();
    await f.pool.query(`INSERT INTO applications(id,client_id,name,owner_person_id,redirect_uri,logout_uri,
      visibility,admission,status,trust_class,origin_challenge,origin_verified_at,activated_at)
      VALUES($1,'accesslobby-web','First-party account client',$2,'https://web.fixture.invalid/callback',
        'https://web.fixture.invalid/','hidden','authenticated_open','active','first_party','fixture-proof',now(),now())`,
    [web, f.owner]);
    await suspendStoredClient(f.pool, web, 'round17-owner-client-suspended');
    const before = (await f.pool.query(`SELECT
      (SELECT json_agg(a ORDER BY a.id) FROM applications a) AS applications,
      (SELECT json_agg(g ORDER BY g.person_id) FROM application_grants g) AS grants,
      (SELECT json_agg(e ORDER BY e.id) FROM application_events e) AS events,
      (SELECT json_agg(c ORDER BY c.id) FROM application_lifecycle_commands c) AS commands`)).rows[0];
    const actions = {
      request: () => f.apps.request(f.owner, { ...fields, clientId: `refused-${randomUUID()}` }, f.auth),
      proof: () => f.apps.verifyOrigin(f.owner, f.app.id, f.auth),
      cancel: () => f.lifecycle.cancel(f.owner, f.app.id, { expectedConfigurationHash: hash, reference: 'round17-refused-cancel' }, f.auth),
      edit: () => f.lifecycle.edit(f.owner, f.app.id, { ...fields, platform: 'web', expectedConfigurationHash: hash, reference: 'round17-refused-edit' }, f.auth),
      resubmit: () => f.lifecycle.resubmit(f.owner, cancelled.id, { expectedConfigurationHash: resubmitHash, reference: 'round17-refused-resubmit' }, f.auth),
      grant: () => f.apps.grant(f.owner, active.id, f.target, undefined, f.auth),
      revoke: () => f.apps.revoke(f.owner, active.id, f.target, f.auth),
      mine: () => f.apps.mine(f.owner, f.auth),
      detail: () => f.lifecycle.detail(f.owner, f.app.id, f.auth),
      portfolio: () => new OwnedApplicationPageStore(f.pool).list(f.owner, {}, f.auth),
      progress: () => new OwnerApplicationProgressStore(f.pool).detail(f.owner, f.app.id, f.auth),
      grants: () => f.grants.list(f.owner, active.id, undefined, f.auth),
      export: () => f.grants.export(f.owner, active.id, f.auth),
    };
    for (const [name, action] of Object.entries(actions)) await assert.rejects(action(), (error: unknown) =>
      error instanceof ApplicationError && error.status === 401 && error.code === 'session_ended', name);
    const after = (await f.pool.query(`SELECT
      (SELECT json_agg(a ORDER BY a.id) FROM applications a) AS applications,
      (SELECT json_agg(g ORDER BY g.person_id) FROM application_grants g) AS grants,
      (SELECT json_agg(e ORDER BY e.id) FROM application_events e) AS events,
      (SELECT json_agg(c ORDER BY c.id) FROM application_lifecycle_commands c) AS commands`)).rows[0];
    assert.deepEqual(after, before);
    // Existing protected callers without browser context still use explicit ownership.
    assert.equal((await f.apps.mine(f.owner)).length, 4);
  } finally { await f.close(); }
});
