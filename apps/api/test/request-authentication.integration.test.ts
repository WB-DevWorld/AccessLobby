import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import type { Pool } from 'pg';
import type { AuthenticatedSubject } from '../src/auth.js';
import { lockRequestAuthentication, RequestAuthenticationError } from '../src/request-authentication.js';
import { SessionRevocations } from '../src/logout.js';
import { PersonControlStore } from '../src/person-controls.js';
import { OperatorStore } from '../src/operators.js';
import { manageOperatorRole } from '../src/manage-operator.js';
import { openIsolatedDatabase } from './isolated-database.js';

const ended = (error: unknown) => error instanceof RequestAuthenticationError && error.status === 401 && error.code === 'session_ended';
async function blocked(pool: Pool, pid: number) {
  for (let attempt = 0; attempt < 300; attempt++) {
    if ((await pool.query('SELECT 1 FROM pg_stat_activity WHERE $1::int=ANY(pg_blocking_pids(pid))', [pid])).rowCount) return;
    await delay(5);
  }
  assert.fail('The operation must actually wait on the owned PostgreSQL blocker');
}
async function fixture() {
  const db = await openIsolatedDatabase(), person = randomUUID(), other = randomUUID(), operator = randomUUID(), appId = randomUUID();
  const actor: AuthenticatedSubject = { issuer: 'https://request.fixture.invalid', subject: randomUUID(), client: `request-${randomUUID()}`,
    sid: randomUUID(), issuedAt: Math.floor(Date.now() / 1000) - 10, expiresAt: Math.floor(Date.now() / 1000) + 300 };
  await db.pool.query("INSERT INTO persons(id,status) SELECT unnest($1::uuid[]),'active'", [[person, other, operator]]);
  await db.pool.query('INSERT INTO iam_subject_links(issuer,subject,person_id) VALUES($1,$2,$3)', [actor.issuer, actor.subject, person]);
  await db.pool.query(`INSERT INTO applications(id,client_id,name,owner_person_id,redirect_uri,logout_uri,visibility,admission,
    trust_class,status,origin_challenge,origin_verified_at,activated_at)
    VALUES($1,$2,'Current request fixture',$3,'https://request.example.test/callback','https://request.example.test/',
      'hidden','authenticated_open','first_party','active','owned-proof',now(),now())`, [appId, actor.client, person]);
  const check = async (auth = actor, id = person, allowEndedSession = false) => {
    const client = await db.pool.connect();
    try {
      await client.query('BEGIN'); await client.query("SET LOCAL statement_timeout='5000ms'");
      await lockRequestAuthentication(client, id, auth, { allowEndedSession }); await client.query('COMMIT');
    } catch (error) { await client.query('ROLLBACK'); throw error; }
    finally { client.release(); }
  };
  const markers = async () => (await db.pool.query(`SELECT (SELECT count(*)::int FROM oidc_logout_events) AS events,
    (SELECT count(*)::int FROM revoked_oidc_sessions) AS revoked`)).rows[0];
  return { ...db, person, other, operator, appId, actor, check, markers, revocations: new SessionRevocations(db.pool) };
}

test('current request requires its durable provider link and expiry while preserving admitted legacy peers with optional SID', async () => {
  const f = await fixture();
  try {
    await f.check();
    await f.check({ ...f.actor, client: 'legacy-admitted-peer', sid: undefined, issuedAt: undefined });
    for (const auth of [{ ...f.actor, subject: randomUUID() }, { ...f.actor, issuer: 'https://foreign.fixture.invalid' },
      { ...f.actor, expiresAt: undefined }, { ...f.actor, expiresAt: Math.floor(Date.now() / 1000) }, { ...f.actor, sid: '' }]) {
      await assert.rejects(f.check(auth), ended);
    }
    await assert.rejects(f.check(f.actor, f.other), ended);
    await f.pool.query(`INSERT INTO applications(id,client_id,name,owner_person_id,redirect_uri,logout_uri,visibility,admission,origin_challenge)
      VALUES($1,'pending-admitted-fixture','Pending fixture',$2,'https://request.example.test/callback','https://request.example.test/',
      'hidden','authenticated_open','owned-proof')`, [randomUUID(), f.person]);
    await assert.rejects(f.check({ ...f.actor, client: 'pending-admitted-fixture' }), ended);
    await f.revocations.revoke(f.actor.issuer, f.actor.sid!, 'owned-engine-event');
    await assert.rejects(f.check(), ended);
    // This exception belongs only to the explicit own-logout completion path.
    await f.check(f.actor, f.person, true);
  } finally { await f.close(); }
});

test('self logout checks queued current authority after a supported suspend/resume and creates no stale markers', async () => {
  const f = await fixture(), blocker = await f.pool.connect();
  let pending: Promise<unknown> | undefined;
  try {
    await blocker.query('BEGIN'); await blocker.query('SELECT id FROM applications WHERE id=$1 FOR UPDATE', [f.appId]);
    const pid = (await blocker.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
    pending = f.revocations.revokeAuthenticated(f.actor, f.person, 'owned-self-end').then(value => value, error => error);
    await blocked(f.pool, pid);
    await manageOperatorRole(f.pool, f.operator, 'grant', 'identity_operator', 'owned-request-fixture');
    const controls = new PersonControlStore(f.pool, new OperatorStore(f.pool));
    await controls.change(f.operator, f.person, { status: 'suspended', expectedVersion: '0', reference: 'request-suspend' });
    await controls.change(f.operator, f.person, { status: 'active', expectedVersion: '1', reference: 'request-resume' });
    await blocker.query('COMMIT'); assert.ok(ended(await pending));
    assert.deepEqual(await f.markers(), { events: 0, revoked: 0 });
  } finally { await blocker.query('ROLLBACK'); blocker.release(); await pending; await f.close(); }
});

test('ordinary request rechecks a SID ended while its actual provider-link SELECT was blocked', async () => {
  const f = await fixture(), blocker = await f.pool.connect();
  let pending: Promise<unknown> | undefined;
  try {
    await blocker.query('BEGIN'); await blocker.query('LOCK TABLE iam_subject_links IN ACCESS EXCLUSIVE MODE');
    const pid = (await blocker.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
    pending = f.check().then(value => value, error => error); await blocked(f.pool, pid);
    await f.revocations.revoke(f.actor.issuer, f.actor.sid!, 'owned-concurrent-engine-end');
    await blocker.query('COMMIT'); assert.ok(ended(await pending));
  } finally { await blocker.query('ROLLBACK'); blocker.release(); await pending; await f.close(); }
});

test('self logout rolls back marker and event when its bearer expires during an actual event-table wait', async () => {
  const f = await fixture(), blocker = await f.pool.connect();
  let pending: Promise<unknown> | undefined;
  try {
    const actor = { ...f.actor, expiresAt: Math.floor(Date.now() / 1000) + 2 };
    await blocker.query('BEGIN'); await blocker.query('LOCK TABLE oidc_logout_events IN ACCESS EXCLUSIVE MODE');
    const pid = (await blocker.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
    pending = f.revocations.revokeAuthenticated(actor, f.person, 'owned-expiring-end').then(value => value, error => error);
    await blocked(f.pool, pid);
    while (Date.now() < actor.expiresAt * 1000 + 10) await delay(10);
    await blocker.query('COMMIT'); assert.ok(ended(await pending));
    assert.deepEqual(await f.markers(), { events: 0, revoked: 0 });
  } finally { await blocker.query('ROLLBACK'); blocker.release(); await pending; await f.close(); }
});

test('own shared logout is concurrent-idempotent but never accepts a foreign subject or missing browser SID', async () => {
  const f = await fixture();
  try {
    await assert.rejects(f.revocations.revokeAuthenticated({ ...f.actor, subject: randomUUID() }, f.person, 'wrong-subject'), ended);
    await assert.rejects(f.revocations.revokeAuthenticated({ ...f.actor, sid: undefined }, f.person, 'missing-sid'), ended);
    const changes = await Promise.all(Array.from({ length: 8 }, () => f.revocations.revokeAuthenticated(f.actor, f.person, 'own-idempotent-end')));
    assert.equal(changes.filter(Boolean).length, 1);
    assert.deepEqual(await f.markers(), { events: 1, revoked: 1 });
    assert.equal(await f.revocations.revokeAuthenticated(f.actor, f.person, 'own-idempotent-end'), false);
    await assert.rejects(f.check(), ended);
  } finally { await f.close(); }
});
