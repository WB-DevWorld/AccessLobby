import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { Pool } from 'pg';
import { openIsolatedDatabase } from './isolated-database.js';
import { PeerSessions, PeerSessionError } from '../src/peer-sessions.js';
import { SessionRevocations } from '../src/logout.js';
import { AccountSessionsStore } from '../src/account-sessions.js';
import { ApplicationStore } from '../src/applications.js';
import { PersonControlStore } from '../src/person-controls.js';
import { OperatorStore } from '../src/operators.js';
import { manageOperatorRole } from '../src/manage-operator.js';

const invalid = (error: unknown) => error instanceof PeerSessionError && error.status === 401;
function gate() {
  let enter!: () => void, release!: () => void;
  const entered = new Promise<void>(resolve => { enter = resolve; });
  const pending = new Promise<void>(resolve => { release = resolve; });
  return { entered, release, async wait() { enter(); await pending; return true; } };
}
async function blocked(pool: Pool, blockerPid: number) {
  for (let attempt = 0; attempt < 300; attempt++) {
    if ((await pool.query('SELECT 1 FROM pg_stat_activity WHERE $1::int=ANY(pg_blocking_pids(pid))', [blockerPid])).rowCount) return;
    await delay(5);
  }
  assert.fail('The operation must wait on the owned PostgreSQL blocker');
}
async function expires(at: number) { while (Date.now() < at * 1000 + 10) await delay(10); }
async function fixture() {
  const db = await openIsolatedDatabase(), person = randomUUID(), operator = randomUUID(), appId = randomUUID();
  const actor = { issuer: 'https://completion.fixture.invalid', subject: randomUUID(), client: `completion-${randomUUID()}`,
    sid: randomUUID(), issuedAt: Math.floor(Date.now() / 1000) - 10, expiresAt: Math.floor(Date.now() / 1000) + 300 };
  await db.pool.query("INSERT INTO persons(id,status) SELECT unnest($1::uuid[]),'active'", [[person, operator]]);
  await db.pool.query('INSERT INTO iam_subject_links(issuer,subject,person_id) VALUES($1,$2,$3)', [actor.issuer, actor.subject, person]);
  await db.pool.query(`INSERT INTO applications(id,client_id,name,owner_person_id,redirect_uri,logout_uri,visibility,admission,
    trust_class,status,origin_challenge,origin_verified_at,activated_at)
    VALUES($1,$2,'Completion fixture',$3,'https://completion.example.test/callback','https://completion.example.test/',
    'hidden','grant_required','first_party','active','owned-proof',now(),now())`, [appId, actor.client, person]);
  await db.pool.query("INSERT INTO application_grants(application_id,person_id,status,granted_by) VALUES($1,$2,'active',$2)", [appId, person]);
  const peers = new PeerSessions(db.pool, actor.issuer, async () => true), accounts = new AccountSessionsStore(db.pool);
  const ownActor = { ...actor, client: 'accesslobby-web', sid: randomUUID() };
  const remove = async () => {
    const current = (await accounts.list(person, ownActor)).sessions.find(row => row.clientId === actor.client)!;
    assert.ok(current); await accounts.end(person, ownActor, current.handle, { expectedState: current.expectedState });
  };
  return { ...db, person, operator, appId, actor, peers, remove };
}

test('receipt issuance rechecks session ending after a real receipt-table wait and rolls back its new capability', async () => {
  const f = await fixture(), blocker = await f.pool.connect();
  let pending: Promise<unknown> | undefined;
  try {
    await blocker.query('BEGIN'); await blocker.query('LOCK TABLE peer_session_receipts IN ACCESS EXCLUSIVE MODE');
    const pid = (await blocker.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
    pending = f.peers.issue(f.actor, f.person).then(value => value, error => error);
    await blocked(f.pool, pid);
    await new SessionRevocations(f.pool).revoke(f.actor.issuer, f.actor.sid, 'owned-engine-ending');
    await blocker.query('COMMIT'); assert.ok(invalid(await pending));
    assert.equal((await f.pool.query('SELECT count(*)::int AS n FROM peer_session_receipts')).rows[0].n, 0);
  } finally { await blocker.query('ROLLBACK'); blocker.release(); await pending; await f.close(); }
});

test('receipt ending cannot use an erased capability after awaited policy even when the same browser has a fresh receipt', async () => {
  const f = await fixture(), policy = gate();
  try {
    const old = await f.peers.issue(f.actor, f.person);
    const racing = new PeerSessions(f.pool, f.actor.issuer, () => policy.wait());
    const pending = racing.end(old.receipt, f.actor.client).then(value => value, error => error);
    await policy.entered; await f.remove();
    const fresh = await f.peers.issue(f.actor, f.person);
    policy.release(); assert.ok(invalid(await pending));
    assert.equal(await new SessionRevocations(f.pool).isRevoked(f.actor.issuer, f.actor.sid), false);
    assert.equal((await f.peers.status(fresh.receipt, f.actor.client)).active, true);
  } finally { policy.release(); await f.close(); }
});

test('receipt status cannot revive an erased pre-transition capability after suspend/resume while policy awaits', async () => {
  const f = await fixture(), policy = gate();
  try {
    const old = await f.peers.issue(f.actor, f.person);
    const racing = new PeerSessions(f.pool, f.actor.issuer, () => policy.wait());
    const pending = racing.status(old.receipt, f.actor.client).then(value => value, error => error);
    await policy.entered;
    await manageOperatorRole(f.pool, f.operator, 'grant', 'identity_operator', 'owned-completion-fixture');
    const controls = new PersonControlStore(f.pool, new OperatorStore(f.pool));
    await controls.change(f.operator, f.person, { status: 'suspended', expectedVersion: '0', reference: 'completion-suspend' });
    await controls.change(f.operator, f.person, { status: 'active', expectedVersion: '1', reference: 'completion-resume' });
    policy.release(); assert.ok(invalid(await pending));
  } finally { policy.release(); await f.close(); }
});

test('receipt ending rechecks admission withdrawn by the supported owner command during awaited policy', async () => {
  const f = await fixture(), policy = gate();
  try {
    const receipt = await f.peers.issue(f.actor, f.person);
    const racing = new PeerSessions(f.pool, f.actor.issuer, () => policy.wait());
    const pending = racing.end(receipt.receipt, f.actor.client).then(value => value, error => error);
    await policy.entered; await new ApplicationStore(f.pool, []).revoke(f.person, f.appId, f.person);
    policy.release(); assert.ok(invalid(await pending));
    assert.equal(await new SessionRevocations(f.pool).isRevoked(f.actor.issuer, f.actor.sid), false);
  } finally { policy.release(); await f.close(); }
});

test('receipt status applies actual expiry after a blocked final revocation query', async () => {
  const f = await fixture(), blocker = await f.pool.connect();
  let pending: Promise<Awaited<ReturnType<PeerSessions['status']>>> | undefined;
  try {
    const short = { ...f.actor, expiresAt: Math.floor(Date.now() / 1000) + 2 };
    const receipt = await f.peers.issue(short, f.person);
    await blocker.query('BEGIN'); await blocker.query('LOCK TABLE revoked_oidc_sessions IN ACCESS EXCLUSIVE MODE');
    const pid = (await blocker.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
    pending = f.peers.status(receipt.receipt, f.actor.client); await blocked(f.pool, pid);
    await expires(short.expiresAt); await blocker.query('COMMIT');
    assert.equal((await pending).active, false);
  } finally { await blocker.query('ROLLBACK'); blocker.release(); await pending; await f.close(); }
});

test('receipt status rechecks locked grant expiry after a blocked final revocation query', async () => {
  const f = await fixture(), blocker = await f.pool.connect();
  let pending: Promise<Awaited<ReturnType<PeerSessions['status']>>> | undefined;
  try {
    const receipt = await f.peers.issue(f.actor, f.person);
    const grantDeadline = Date.now() + 2000;
    await new ApplicationStore(f.pool, []).grant(f.person, f.appId, f.person, new Date(grantDeadline).toISOString());
    await blocker.query('BEGIN'); await blocker.query('LOCK TABLE revoked_oidc_sessions IN ACCESS EXCLUSIVE MODE');
    const pid = (await blocker.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
    pending = f.peers.status(receipt.receipt, f.actor.client); await blocked(f.pool, pid);
    const waits = (await f.pool.query('SELECT query FROM pg_stat_activity WHERE $1::int=ANY(pg_blocking_pids(pid))', [pid])).rows;
    assert.ok(waits.some(row => row.query.includes('FROM revoked_oidc_sessions')));
    while (Date.now() <= grantDeadline) await delay(10);
    await blocker.query('COMMIT');
    assert.ok(receipt.expiresAt > Math.floor(Date.now() / 1000));
    assert.equal((await pending).active, false);
  } finally { await blocker.query('ROLLBACK'); blocker.release(); await pending; await f.close(); }
});

test('receipt callbacks can use a pool with one connection without a nested checkout', async () => {
  const f = await fixture();
  const schema = (await f.pool.query('SELECT current_schema() AS schema')).rows[0].schema;
  const pool = new Pool({ connectionString: process.env.TEST_DATABASE_URL, max: 1, connectionTimeoutMillis: 500, options: `-c search_path=${schema}` });
  try {
    const policy = async () => { await pool.query('SELECT 1'); return true; };
    const peers = new PeerSessions(pool, f.actor.issuer, policy, policy);
    const receipt = await peers.issue(f.actor, f.person);
    assert.equal((await peers.status(receipt.receipt, f.actor.client)).active, true);
    await peers.end(receipt.receipt, f.actor.client);
    await peers.end(receipt.receipt, f.actor.client);
  } finally { await pool.end(); await f.close(); }
});

test('a first receipt ending cannot write a new event after another supported ending wins during its actual event INSERT wait', async () => {
  const f = await fixture(), blocker = await f.pool.connect();
  let pending: Promise<unknown> | undefined;
  try {
    const receipt = await f.peers.issue(f.actor, f.person);
    const event = 'peer-end:' + createHash('sha256').update(receipt.receipt).digest('hex');
    // An uncommitted duplicate event owns only its unique-key conflict. An
    // independent signed-engine ending can still commit on another event key.
    await blocker.query('BEGIN');
    await blocker.query('INSERT INTO oidc_logout_events(issuer,jti) VALUES($1,$2)', [f.actor.issuer, event]);
    const pid = (await blocker.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
    pending = f.peers.end(receipt.receipt, f.actor.client).then(value => value, error => error);
    await blocked(f.pool, pid);
    await new SessionRevocations(f.pool).revoke(f.actor.issuer, f.actor.sid, 'owned-concurrent-engine-ending');
    await blocker.query('ROLLBACK'); assert.ok(invalid(await pending));
    assert.equal((await f.pool.query('SELECT 1 FROM oidc_logout_events WHERE issuer=$1 AND jti=$2', [f.actor.issuer, event])).rowCount, 0);
  } finally { await blocker.query('ROLLBACK'); blocker.release(); await pending; await f.close(); }
});

test('receipt ending rolls back its own event and marker if the capability expires during an actual event INSERT wait', async () => {
  const f = await fixture(), blocker = await f.pool.connect();
  let pending: Promise<unknown> | undefined;
  try {
    const short = { ...f.actor, expiresAt: Math.floor(Date.now() / 1000) + 2 };
    const receipt = await f.peers.issue(short, f.person);
    const event = 'peer-end:' + createHash('sha256').update(receipt.receipt).digest('hex');
    await blocker.query('BEGIN');
    await blocker.query('INSERT INTO oidc_logout_events(issuer,jti) VALUES($1,$2)', [f.actor.issuer, event]);
    const pid = (await blocker.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
    pending = f.peers.end(receipt.receipt, f.actor.client).then(value => value, error => error);
    await blocked(f.pool, pid); await expires(short.expiresAt);
    await blocker.query('ROLLBACK'); assert.ok(invalid(await pending));
    assert.equal(await new SessionRevocations(f.pool).isRevoked(f.actor.issuer, f.actor.sid), false);
    assert.equal((await f.pool.query('SELECT 1 FROM oidc_logout_events')).rowCount, 0);
  } finally { await blocker.query('ROLLBACK'); blocker.release(); await pending; await f.close(); }
});
