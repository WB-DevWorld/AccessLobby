import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import type { Pool } from 'pg';
import type { AuthenticatedSubject } from '../src/auth.js';
import { openIsolatedDatabase } from './isolated-database.js';
import { PersonControlStore } from '../src/person-controls.js';
import { OperatorError, OperatorStore } from '../src/operators.js';
import { manageOperatorRole } from '../src/manage-operator.js';
import { ApplicationStore } from '../src/applications.js';
import { ApplicationReviewStore } from '../src/application-reviews.js';
import { ApplicationLaunchStore } from '../src/application-launch.js';
import { ApplicationSuspensionStore } from '../src/application-suspension.js';
import { SessionInspectionStore } from '../src/session-inspection.js';
import { ActivationJobStore } from '../src/activation-jobs.js';
import { PeerSessions } from '../src/peer-sessions.js';
import { OperatorAccessDirectoryStore } from '../src/operator-access-directory.js';
import { PersonRelationshipsStore } from '../src/person-relationships.js';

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

const ended = (error: unknown) => error instanceof OperatorError && error.status === 401 && error.code === 'session_ended';
async function waitForBlock(pool: Pool, pid: number) {
  for (let attempt = 0; attempt < 300; attempt++) {
    if ((await pool.query('SELECT 1 FROM pg_stat_activity WHERE $1::int=ANY(pg_blocking_pids(pid))', [pid])).rowCount) return;
    await delay(5);
  }
  assert.fail('The operation must actually wait on the controlled PostgreSQL lock');
}

async function fixture() {
  const db = await openIsolatedDatabase(), { pool } = db;
  const actor = randomUUID(), owner = randomUUID(), target = randomUUID(), reviewer = randomUUID();
  await pool.query("INSERT INTO persons(id,status) SELECT unnest($1::uuid[]),'active'", [[actor, owner, target, reviewer]]);
  for (const role of ['identity_operator', 'application_operator', 'application_reviewer'] as const) {
    await manageOperatorRole(pool, actor, 'grant', role, 'production-authority-fixture');
  }
  await manageOperatorRole(pool, reviewer, 'grant', 'application_reviewer', 'production-independent-reviewer');
  const auth: AuthenticatedSubject = { issuer: 'https://authority.fixture.invalid', subject: `fixture-${actor}`,
    client: 'accesslobby-web', sid: randomUUID(), issuedAt: Math.floor(Date.now() / 1000) - 10, expiresAt: Math.floor(Date.now() / 1000) + 300 };
  await pool.query('INSERT INTO iam_subject_links(issuer,subject,person_id) VALUES($1,$2,$3)', [auth.issuer, auth.subject, actor]);
  const operators = new OperatorStore(pool), people = new PersonControlStore(pool, operators), reviews = new ApplicationReviewStore(pool, operators);
  const launches = new ApplicationLaunchStore(pool, operators), suspension = new ApplicationSuspensionStore(pool, operators);
  const sessions = new SessionInspectionStore(pool, operators), jobs = new ActivationJobStore(pool, operators);
  const proofs = new Map<string, string>();
  const apps = new ApplicationStore(pool, [], async host => proofs.has(host) ? [[proofs.get(host)!]] : []);
  const request = async () => apps.request(owner, { clientId: `authority-${randomUUID()}`, name: 'Authority fixture',
    redirectUri: 'https://authority.example.test/callback', logoutUri: 'https://authority.example.test/logout', visibility: 'hidden', admission: 'grant_required' });
  const unreviewed = await request(), approved = await request();
  proofs.set(approved.originVerificationHost, approved.originVerificationValue);
  await apps.verifyOrigin(owner, approved.id);
  const approvedDetail = await reviews.detail(reviewer, approved.id);
  const reviewReference = 'production-authority-review';
  await reviews.record(reviewer, approved.id, { decision: 'approved', reference: reviewReference, configurationHash: approvedDetail.application.configurationHash });
  const queueInput = { configurationHash: approvedDetail.application.configurationHash, reviewReference };
  const retryApp = await request();
  proofs.set(retryApp.originVerificationHost, retryApp.originVerificationValue);
  await apps.verifyOrigin(owner, retryApp.id);
  const retryDetail = await reviews.detail(reviewer, retryApp.id);
  await reviews.record(reviewer, retryApp.id, { decision: 'approved', reference: reviewReference, configurationHash: retryDetail.application.configurationHash });
  const job = await jobs.enqueue(actor, retryApp.id, { configurationHash: retryDetail.application.configurationHash, reviewReference });
  await pool.query("UPDATE application_activation_jobs SET status='failed',attempt=1,retryable=true,last_error='activation_dns_unavailable' WHERE id=$1", [job.job.id]);
  const activeId = randomUUID(), activeClient = `authority-${activeId}`;
  await pool.query(`INSERT INTO applications(id,client_id,name,owner_person_id,redirect_uri,logout_uri,visibility,admission,
    trust_class,status,origin_challenge,origin_verified_at,activated_at)
    VALUES($1,$2,'Active authority fixture',$3,'https://authority.example.test/callback','https://authority.example.test/logout',
      'hidden','grant_required','first_party','active','disposable-proof',now(),now())`, [activeId, activeClient, owner]);
  const peer = new PeerSessions(pool, auth.issuer, async () => true);
  const targetSubject = `fixture-${target}`;
  await pool.query('INSERT INTO iam_subject_links(issuer,subject,person_id) VALUES($1,$2,$3)', [auth.issuer, targetSubject, target]);
  await pool.query("INSERT INTO application_grants(application_id,person_id,status,granted_by) VALUES($1,$2,'active',$3)", [activeId, target, owner]);
  await peer.issue({ ...auth, subject: targetSubject, client: activeClient, sid: randomUUID() }, target);
  const association = (await sessions.list(actor, target)).sessions[0]!;
  const launch = await launches.get(actor, activeId);
  const review = await reviews.detail(actor, unreviewed.id);
  const mutations = {
    status: (token: AuthenticatedSubject, by = actor) => people.change(by, target, { status: 'suspended', expectedVersion: '0', reference: 'production-status-change' }, token),
    review: (token: AuthenticatedSubject, by = actor) => reviews.record(by, unreviewed.id, { decision: 'rejected', reference: 'production-review-change', configurationHash: review.application.configurationHash }, token),
    launch: (token: AuthenticatedSubject, by = actor) => launches.set(by, activeId, { launchUrl: 'https://authority.example.test/open', expectedVersion: launch.launch.version, reference: 'production-launch-change' }, token),
    suspension: (token: AuthenticatedSubject, by = actor) => suspension.suspend(by, activeId, { expectedStatus: 'active', expectedVersion: '0', confirmationClientId: activeClient, reference: 'production-app-suspension' }, token),
    session: (token: AuthenticatedSubject, by = actor) => sessions.end(by, target, association.handle, { expectedState: association.expectedState, reference: 'production-session-ending' }, token),
    enqueue: (token: AuthenticatedSubject, by = actor) => jobs.enqueue(by, approved.id, queueInput, token),
    retry: (token: AuthenticatedSubject, by = actor) => jobs.retry(by, job.job.id, { expectedAttempt: 1 }, token),
  };
  const reads = [
    (token: AuthenticatedSubject) => people.detail(actor, target, token),
    (token: AuthenticatedSubject) => reviews.detail(actor, approved.id, token),
    (token: AuthenticatedSubject) => launches.get(actor, activeId, token),
    (token: AuthenticatedSubject) => suspension.detail(actor, activeId, token),
    (token: AuthenticatedSubject) => sessions.list(actor, target, undefined, token),
    (token: AuthenticatedSubject) => jobs.list(actor, undefined, token),
    (token: AuthenticatedSubject) => jobs.detail(actor, job.job.id, token),
  ];
  const snapshot = async () => (await pool.query(`SELECT
    (SELECT row_to_json(p) FROM persons p WHERE id=$1) AS target,
    (SELECT json_agg(a ORDER BY a.id) FROM applications a) AS apps,
    (SELECT json_agg(r ORDER BY r.id) FROM application_reviews r) AS reviews,
    (SELECT json_agg(j ORDER BY j.id) FROM application_activation_jobs j) AS jobs,
    (SELECT json_agg(l ORDER BY l.application_id) FROM application_launches l) AS launches,
    (SELECT json_agg(c ORDER BY c.id) FROM application_launch_commands c) AS commands,
    (SELECT json_agg(r ORDER BY r.receipt_hash) FROM peer_session_receipts r) AS receipts,
    (SELECT json_agg(e ORDER BY e.handle) FROM console_session_endings e) AS endings,
    (SELECT json_agg(e ORDER BY e.id) FROM application_events e) AS app_events,
    (SELECT json_agg(e ORDER BY e.id) FROM operator_audit_events e) AS audits`, [target])).rows[0];
  return { ...db, actor, owner, target, auth, mutations, reads, snapshot };
}

test('operator status mutation rejects a cutoff advanced while queued on the actor lock', async () => {
  const f = await fixture(), blocker = await f.pool.connect();
  try {
    const before = await f.snapshot();
    await blocker.query('BEGIN');
    const pid = (await blocker.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
    await blocker.query('SELECT id FROM persons WHERE id=$1 FOR UPDATE', [f.actor]);
    const pending = f.mutations.status(f.auth).then(() => null, error => error as unknown);
    await waitForBlock(f.pool, pid);
    await blocker.query('UPDATE persons SET session_not_before=$2 WHERE id=$1', [f.actor, f.auth.issuedAt! + 1]);
    await blocker.query('COMMIT');
    assert(ended(await pending));
    assert.deepEqual(await f.snapshot(), before);
  } finally { await blocker.query('ROLLBACK'); blocker.release(); await f.close(); }
});

test('every operator mutation rejects stale, foreign, expired, peer and ended browser authentication before writes', async () => {
  const f = await fixture();
  try {
    const before = await f.snapshot();
    for (const [name, mutate] of Object.entries(f.mutations)) {
      for (const replacement of [{ issuedAt: 0 }, { expiresAt: 0 }, { sid: undefined }, { client: 'peer-client' },
        { subject: 'foreign-subject' }, { issuer: 'https://foreign.invalid' }]) {
        if ('issuedAt' in replacement) await f.pool.query('UPDATE persons SET session_not_before=1 WHERE id=$1', [f.actor]);
        await assert.rejects(mutate({ ...f.auth, ...replacement }), ended, name);
        await f.pool.query('UPDATE persons SET session_not_before=0 WHERE id=$1', [f.actor]);
      }
    }
    await f.pool.query("INSERT INTO revoked_oidc_sessions(issuer,sid,expires_at) VALUES($1,$2,now()+interval '1 hour')", [f.auth.issuer, f.auth.sid]);
    for (const [name, mutate] of Object.entries(f.mutations)) await assert.rejects(mutate(f.auth), ended, name);
    assert.deepEqual(await f.snapshot(), before);
  } finally { await f.close(); }
});

test('all operator mutations recheck a changed cutoff after genuine application/person lock waits', async () => {
  const f = await fixture();
  try {
    const before = await f.snapshot();
    for (const [name, mutate] of Object.entries(f.mutations)) {
      const blocker = await f.pool.connect();
      try {
        await f.pool.query('UPDATE persons SET session_not_before=0 WHERE id=$1', [f.actor]);
        await blocker.query('BEGIN'); const pid = (await blocker.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
        await blocker.query('SELECT id FROM persons WHERE id=$1 FOR UPDATE', [f.actor]);
        const pending = mutate(f.auth).then(() => null, error => error as unknown);
        await waitForBlock(f.pool, pid);
        await blocker.query('UPDATE persons SET session_not_before=$2 WHERE id=$1', [f.actor, f.auth.issuedAt! + 1]);
        await blocker.query('COMMIT');
        assert(ended(await pending), name);
      } finally { await blocker.query('ROLLBACK'); blocker.release(); }
    }
    assert.deepEqual(await f.snapshot(), before);
  } finally { await f.close(); }
});

test('operator mutation audit waits cannot commit work after its authenticating browser session ends', async () => {
  const f = await fixture();
  try {
    const before = await f.snapshot();
    for (const [name, mutate] of Object.entries(f.mutations)) {
      const blocker = await f.pool.connect();
      try {
        await blocker.query('BEGIN'); const pid = (await blocker.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
        await blocker.query('LOCK TABLE operator_audit_events IN ACCESS EXCLUSIVE MODE');
        const pending = mutate(f.auth).then(() => null, error => error as unknown);
        await waitForBlock(f.pool, pid);
        const queries = (await f.pool.query('SELECT query FROM pg_stat_activity WHERE $1::int=ANY(pg_blocking_pids(pid))', [pid])).rows;
        assert(queries.some(row => row.query.includes('INSERT INTO operator_audit_events')), name);
        await f.pool.query("INSERT INTO revoked_oidc_sessions(issuer,sid,expires_at) VALUES($1,$2,now()+interval '1 hour')", [f.auth.issuer, f.auth.sid]);
        await blocker.query('COMMIT');
        assert(ended(await pending), name);
      } finally {
        await blocker.query('ROLLBACK'); blocker.release();
        await f.pool.query('DELETE FROM revoked_oidc_sessions WHERE issuer=$1 AND sid=$2', [f.auth.issuer, f.auth.sid]);
      }
      assert.deepEqual(await f.snapshot(), before, name);
    }
  } finally { await f.close(); }
});

test('current authorized operator actions remain usable while ordinary people and revoked grants deny every mutation', async () => {
  for (const name of ['status', 'review', 'launch', 'suspension', 'session', 'enqueue', 'retry'] as const) {
    const f = await fixture();
    try {
      const mutate = f.mutations[name], before = await f.snapshot();
      await assert.rejects(mutate(f.auth, f.owner), (error: unknown) => error instanceof OperatorError && error.status === 403, name);
      await f.pool.query(`UPDATE platform_operator_roles SET revoked_at=clock_timestamp(),revoke_reference='production-revoked-fixture'
        WHERE person_id=$1`, [f.actor]);
      await assert.rejects(mutate(f.auth), (error: unknown) => error instanceof OperatorError && error.status === 403, name);
      assert.deepEqual(await f.snapshot(), before, name);
      for (const role of ['identity_operator', 'application_reviewer', 'application_operator'] as const) {
        await manageOperatorRole(f.pool, f.actor, 'grant', role, 'production-restored-fixture');
      }
      // Restored independent review authority cannot revive an old activation
      // request, so these two use current, unchanged grants instead below.
      if (name === 'enqueue' || name === 'retry') {
        // The retry's original requester generation is intentionally protected.
        // Its stale-generation denial is covered by the retained worker suite.
        if (name === 'retry') await assert.rejects(mutate(f.auth), (error: unknown) => error instanceof OperatorError && error.status === 403);
        else assert.equal((await mutate(f.auth)).job.status, 'queued');
      } else await mutate(f.auth);
    } finally { await f.close(); }
  }
});

test('an operator bearer that expires during an audited mutation wait rolls every business write back', async () => {
  const f = await fixture(), blocker = await f.pool.connect();
  try {
    const before = await f.snapshot();
    const auth = { ...f.auth, expiresAt: Math.floor(Date.now() / 1000) + 2 };
    await blocker.query('BEGIN'); const pid = (await blocker.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
    await blocker.query('LOCK TABLE operator_audit_events IN ACCESS EXCLUSIVE MODE');
    const pending = f.mutations.status(auth).then(() => null, error => error as unknown);
    await waitForBlock(f.pool, pid);
    await delay(Math.max(0, auth.expiresAt * 1000 - Date.now()) + 20);
    await blocker.query('COMMIT');
    assert(ended(await pending));
    assert.deepEqual(await f.snapshot(), before);
  } finally { await blocker.query('ROLLBACK'); blocker.release(); await f.close(); }
});

test('legacy operator detail and session/job reads fence current browser authentication around bounded selection', async () => {
  const f = await fixture();
  try {
    for (const read of f.reads) {
      for (const replacement of [{ expiresAt: 0 }, { sid: undefined }, { subject: 'foreign-subject' }, { client: 'peer-client' }]) {
        await assert.rejects(read({ ...f.auth, ...replacement }), ended);
      }
    }
    const blocker = await f.pool.connect();
    try {
      await blocker.query('BEGIN'); const pid = (await blocker.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
      await blocker.query('LOCK TABLE applications IN ACCESS EXCLUSIVE MODE');
      const pending = f.reads.map(read => read(f.auth).then(() => null, error => error as unknown));
      await waitForBlock(f.pool, pid);
      await f.pool.query("INSERT INTO revoked_oidc_sessions(issuer,sid,expires_at) VALUES($1,$2,now()+interval '1 hour')", [f.auth.issuer, f.auth.sid]);
      await blocker.query('COMMIT');
      for (const result of await Promise.all(pending)) assert(ended(result));
    } finally { await blocker.query('ROLLBACK'); blocker.release(); }
  } finally { await f.close(); }
});

async function registerWebClient(f: Awaited<ReturnType<typeof fixture>>) {
  const id = randomUUID();
  await f.pool.query(`INSERT INTO applications(id,client_id,name,owner_person_id,redirect_uri,logout_uri,
    visibility,admission,status,trust_class,origin_challenge,origin_verified_at,activated_at)
    VALUES($1,'accesslobby-web','First-party account client',$2,'https://web.fixture.invalid/callback',
      'https://web.fixture.invalid/','hidden','authenticated_open','active','first_party','fixture-proof',now(),now())`,
  [id, f.owner]);
  return id;
}

test('every operator mutation refuses a suspended authenticating client before changing domain records', async () => {
  const f = await fixture();
  try {
    const web = await registerWebClient(f);
    await suspendStoredClient(f.pool, web, 'round17-client-suspended');
    const before = await f.snapshot();
    for (const [name, mutate] of Object.entries(f.mutations)) await assert.rejects(mutate(f.auth), ended, name);
    assert.deepEqual(await f.snapshot(), before);
  } finally { await f.close(); }
});

test('operator private reads require the current stored client while missing-row legacy callers remain supported', async () => {
  const f = await fixture();
  try {
    const operators = new OperatorStore(f.pool), directory = new OperatorAccessDirectoryStore(f.pool);
    const relationships = new PersonRelationshipsStore(f.pool, operators);
    const reads = [...f.reads,
      (token: AuthenticatedSubject) => operators.access(f.actor, token),
      (token: AuthenticatedSubject) => directory.list(f.actor, token),
      (token: AuthenticatedSubject) => relationships.memberships(f.actor, f.target, {}, token),
      (token: AuthenticatedSubject) => relationships.applications(f.actor, f.target, {}, token)];
    // The HTTP signature/allowlist boundary already admitted legacy clients.
    for (const read of reads) await read(f.auth);
    const web = await registerWebClient(f);
    for (const read of reads) await read(f.auth);
    await suspendStoredClient(f.pool, web, 'round17-client-read-suspended');
    for (const read of reads) await assert.rejects(read(f.auth), ended);
    await f.pool.query("UPDATE applications SET status='requested',trust_class='unreviewed' WHERE id=$1", [web]);
    for (const read of reads) await assert.rejects(read(f.auth), ended);
    // Trusted protected callers without an HTTP bearer retain their explicit role authority.
    assert.equal((await operators.access(f.actor)).capabilities.read, true);
  } finally { await f.close(); }
});

test('a registry suspension winning an actual client-row wait prevents all operator business writes', async () => {
  const f = await fixture();
  try {
    const web = await registerWebClient(f);
    for (const [name, mutate] of Object.entries(f.mutations)) {
      const blocker = await f.pool.connect();
      try {
        await blocker.query('BEGIN');
        const pid = (await blocker.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
        await blocker.query("UPDATE applications SET status='suspended' WHERE id=$1", [web]);
        const pending = mutate(f.auth).then(() => null, error => error as unknown);
        await waitForBlock(f.pool, pid);
        const waiting = (await f.pool.query('SELECT query FROM pg_stat_activity WHERE $1::int=ANY(pg_blocking_pids(pid))', [pid])).rows;
        assert(waiting.some(row => /SELECT status,trust_class FROM applications WHERE client_id=\$1 FOR SHARE/.test(row.query)), name);
        await blocker.query('COMMIT');
        const before = await f.snapshot();
        assert(ended(await pending), name);
        assert.deepEqual(await f.snapshot(), before, name);
      } finally { await blocker.query('ROLLBACK'); blocker.release(); }
      await f.pool.query("UPDATE applications SET status='active' WHERE id=$1", [web]);
    }
  } finally { await f.close(); }
});

test('an authorized operator mutation fences client suspension until its audit and state commit together', async () => {
  const f = await fixture(), auditBlocker = await f.pool.connect();
  let pending: Promise<unknown> | undefined, suspended: Promise<unknown> | undefined;
  try {
    const web = await registerWebClient(f);
    await auditBlocker.query('BEGIN');
    const pid = (await auditBlocker.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
    await auditBlocker.query('LOCK TABLE operator_audit_events IN ACCESS EXCLUSIVE MODE');
    pending = f.mutations.status(f.auth);
    await waitForBlock(f.pool, pid);
    const mutation = (await f.pool.query('SELECT pid,query FROM pg_stat_activity WHERE $1::int=ANY(pg_blocking_pids(pid))', [pid])).rows
      .find(row => row.query.includes('INSERT INTO operator_audit_events'));
    assert(mutation, 'business mutation reached its controlled audit wait');
    suspended = suspendStoredClient(f.pool, web, 'round17-client-serialized');
    await waitForBlock(f.pool, mutation.pid);
    await auditBlocker.query('COMMIT');
    await pending; await suspended;
    assert.equal((await f.pool.query('SELECT status FROM persons WHERE id=$1', [f.target])).rows[0].status, 'suspended');
    assert.equal((await f.pool.query('SELECT status FROM applications WHERE id=$1', [web])).rows[0].status, 'suspended');
    assert.equal((await f.pool.query("SELECT count(*)::int AS n FROM operator_audit_events WHERE target_id=$1 AND action='person.suspended'", [f.target])).rows[0].n, 1);
  } finally {
    await auditBlocker.query('ROLLBACK'); auditBlocker.release();
    await Promise.allSettled([pending, suspended]); await f.close();
  }
});
