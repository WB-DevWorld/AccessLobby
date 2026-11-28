import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import type { AuthenticatedSubject } from '../src/auth.js';
import { openIsolatedDatabase } from './isolated-database.js';
import { PersonRelationshipsStore } from '../src/person-relationships.js';
import { OperatorError, OperatorStore, type OperatorPermission, type OperatorRole } from '../src/operators.js';
import { manageOperatorRole } from '../src/manage-operator.js';

const rejected = (status: number, code: string) => (error: unknown) => error instanceof OperatorError && error.status === status && error.code === code;
const orgId = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const appId = (n: number) => `20000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

async function fixture() {
  const database = await openIsolatedDatabase();
  const actor = randomUUID(), target = randomUUID(), ordinary = randomUUID();
  for (const id of [actor, target, ordinary]) await database.pool.query("INSERT INTO persons(id,status) VALUES($1,'active')", [id]);
  await manageOperatorRole(database.pool, actor, 'grant', 'support_reader', 'person-relationships-fixture');
  const operators = new OperatorStore(database.pool);
  const auth: AuthenticatedSubject = { issuer: 'https://relationships.fixture.invalid', subject: `subject-${actor}`, client: 'accesslobby-web',
    sid: 'operator-browser-fixture', issuedAt: Math.floor(Date.now() / 1000), expiresAt: Math.floor(Date.now() / 1000) + 600 };
  await database.pool.query('INSERT INTO iam_subject_links(issuer,subject,person_id) VALUES($1,$2,$3)', [auth.issuer, auth.subject, actor]);
  const store = new PersonRelationshipsStore(database.pool, operators);
  const readMemberships = (person: string, targetId: unknown, query?: unknown, authentication = auth) => store.memberships(person, targetId, query, authentication);
  const readApplications = (person: string, targetId: unknown, query?: unknown, authentication = auth) => store.applications(person, targetId, query, authentication);
  return { ...database, actor, target, ordinary, operators, store, auth, readMemberships, readApplications };
}

async function organization(f: Awaited<ReturnType<typeof fixture>>, n: number, person = f.target) {
  await f.pool.query(`INSERT INTO organizations(id,name,status,created_by) VALUES($1,$2,$3,$4)`,
    [orgId(n), `Stored organization ${n}`, n === 1 ? 'suspended' : 'active', f.ordinary]);
  await f.pool.query(`INSERT INTO organization_memberships(organization_id,person_id,role,status,joined_at,ended_at)
    VALUES($1,$2,$3,$4,'2026-01-02T03:04:05Z',$5)`, [orgId(n), person, n === 0 ? 'owner' : n === 1 ? 'administrator' : 'member',
    n === 2 ? 'left' : n === 3 ? 'removed' : 'active', n === 2 || n === 3 ? '2026-02-03T04:05:06Z' : null]);
}

async function application(f: Awaited<ReturnType<typeof fixture>>, n: number, owner = f.target) {
  const status = ['requested', 'active', 'suspended', 'cancelled'][n % 4];
  await f.pool.query(`INSERT INTO applications(id,client_id,name,owner_person_id,redirect_uri,logout_uri,backchannel_logout_uri,
    visibility,admission,trust_class,status,created_at,activated_at,origin_challenge,origin_verified_at)
    VALUES($1,$2,$3,$4,'https://private-callback.example.test/callback','https://private-callback.example.test/logout',
    'https://private-callback.example.test/backchannel',$5,$6,$7,$8,'2026-01-02T03:04:05Z',$9,'private-origin-challenge',$9)`,
  [appId(n), `person_relation_${n}`, `Stored application ${n}`, owner, n % 2 ? 'hidden' : 'discoverable',
    n % 2 ? 'grant_required' : 'authenticated_open', status === 'active' ? 'first_party' : n === 2 ? 'external' : 'unreviewed', status,
    status === 'active' ? '2026-02-03T04:05:06Z' : null]);
}

test('person relationships require current explicit console authority before validating targets or queries', async () => {
  const f = await fixture();
  try {
    await organization(f, 0, f.ordinary);
    await application(f, 0, f.ordinary);
    // Owning an application and an organization role cannot confer console read authority.
    for (const actor of [f.ordinary, f.target, randomUUID(), 'invalid', { roles: ['support_reader'] } as unknown as string]) {
      for (const read of [f.readMemberships, f.readApplications]) {
        await assert.rejects(read(actor, f.target), rejected(403, 'operator_access_denied'));
        await assert.rejects(read(actor, 'invalid-target', { after: ['bad'] }), rejected(403, 'operator_access_denied'));
      }
    }
    for (const role of ['application_reviewer', 'identity_operator', 'application_operator'] as OperatorRole[]) {
      const actor = randomUUID();
      await f.pool.query("INSERT INTO persons(id,status) VALUES($1,'active')", [actor]);
      await manageOperatorRole(f.pool, actor, 'grant', role, `person-relationships-${role}`);
      const auth = { ...f.auth, subject: `subject-${actor}` };
      await f.pool.query('INSERT INTO iam_subject_links(issuer,subject,person_id) VALUES($1,$2,$3)', [auth.issuer, auth.subject, actor]);
      assert.equal((await f.readMemberships(actor, f.target, undefined, auth)).personId, f.target);
      assert.equal((await f.readApplications(actor, f.target, undefined, auth)).personId, f.target);
    }
    await manageOperatorRole(f.pool, f.actor, 'revoke', 'support_reader', 'person-relationships-revoke');
    await assert.rejects(f.readMemberships(f.actor, f.target), rejected(403, 'operator_access_denied'));
    await assert.rejects(f.readApplications(f.actor, f.target), rejected(403, 'operator_access_denied'));
    await manageOperatorRole(f.pool, f.actor, 'grant', 'support_reader', 'person-relationships-restore');
    await f.pool.query("UPDATE persons SET status='suspended' WHERE id=$1", [f.actor]);
    await assert.rejects(f.readMemberships(f.actor, f.target), rejected(403, 'operator_access_denied'));
    await assert.rejects(f.readApplications(f.actor, f.target), rejected(403, 'operator_access_denied'));
  } finally { await f.close(); }
});

test('person relationship unknown targets have safe404 and exact bounded query validation', async () => {
  const f = await fixture();
  try {
    for (const read of [f.readMemberships, f.readApplications]) {
      for (const target of [randomUUID(), 'invalid', null, [], { id: f.target }]) {
        await assert.rejects(read(f.actor, target, { after: 'bad' }), rejected(404, 'person_not_found'));
      }
      for (const query of [null, [], 'after', 1, { limit: '1000' }, { after: f.target, other: '' }, Object.create({ after: f.target })]) {
        await assert.rejects(read(f.actor, f.target, query), rejected(400, 'invalid_admin_query'));
      }
      for (const after of [null, [], [f.target], {}, 1, 'not-a-uuid', "'; SELECT pg_sleep(1);--", 'x'.repeat(1024)]) {
        await assert.rejects(read(f.actor, f.target, { after }), rejected(400, 'invalid_admin_cursor'));
      }
      assert.equal((await read(f.actor, f.target, { after: '' })).nextCursor, null);
      assert.equal((await read(f.actor, f.target, Object.create(null))).personId, f.target);
    }
  } finally { await f.close(); }
});

test('membership investigation uses person-bound native UUID pages and separate current status and recorded role', async () => {
  const f = await fixture();
  try {
    for (let i = 0; i < 30; i++) await organization(f, i);
    await organization(f, 99, f.ordinary);
    await f.pool.query("UPDATE persons SET status='suspended' WHERE id=$1", [f.target]);
    const first = await f.readMemberships(f.actor, f.target.toUpperCase());
    const second = await f.readMemberships(f.actor, f.target, { after: first.nextCursor });
    assert.equal(first.memberships.length, 25); assert.equal(first.nextCursor, orgId(24));
    assert.equal(second.memberships.length, 5); assert.equal(second.nextCursor, null);
    const rows = [...first.memberships, ...second.memberships];
    assert.deepEqual(rows.map(row => row.organizationId), Array.from({ length: 30 }, (_, i) => orgId(i)));
    assert.equal(rows[0]?.role, 'owner'); assert.equal(rows[1]?.role, 'administrator');
    assert.equal(rows[1]?.organizationStatus, 'suspended'); assert.equal(rows[1]?.membershipStatus, 'active');
    assert.equal(rows[2]?.membershipStatus, 'left'); assert.equal(rows[3]?.membershipStatus, 'removed');
    assert.equal(rows[2]?.endedAt, '2026-02-03T04:05:06.000Z'); assert.equal(rows[4]?.endedAt, null);
    assert.equal(rows[0]?.joinedAt, '2026-01-02T03:04:05.000Z');
    assert.deepEqual((await f.readMemberships(f.actor, f.ordinary)).memberships.map(row => row.organizationId), [orgId(99)]);
    assert.deepEqual((await f.readMemberships(f.actor, f.target, { after: orgId(99) })).memberships, []);
    await f.pool.query("UPDATE organizations SET name='Current stored organization',status='suspended' WHERE id=$1", [orgId(0)]);
    await f.pool.query("UPDATE organization_memberships SET role='member',status='removed',ended_at='2026-03-04T05:06:07Z' WHERE organization_id=$1 AND person_id=$2", [orgId(0), f.target]);
    const current = (await f.readMemberships(f.actor, f.target)).memberships[0]!;
    assert.equal(current.organizationName, 'Current stored organization'); assert.equal(current.organizationStatus, 'suspended');
    assert.equal(current.role, 'member'); assert.equal(current.membershipStatus, 'removed');
    assert.equal(current.endedAt, '2026-03-04T05:06:07.000Z');
    assert.deepEqual(Object.keys(current).sort(), ['endedAt', 'joinedAt', 'membershipStatus', 'organizationId', 'organizationName', 'organizationStatus', 'role']);
  } finally { await f.close(); }
});

test('owned application investigation keeps inactive and hidden records, native pages and fresh registry metadata', async () => {
  const f = await fixture();
  try {
    for (let i = 0; i < 29; i++) await application(f, i);
    await application(f, 99, f.ordinary);
    await f.pool.query(`INSERT INTO application_grants(application_id,person_id,status,granted_by) VALUES($1,$2,'active',$3)`, [appId(99), f.target, f.ordinary]);
    const first = await f.readApplications(f.actor, f.target);
    const second = await f.readApplications(f.actor, f.target, { after: first.nextCursor });
    assert.equal(first.applications.length, 25); assert.equal(first.nextCursor, appId(24));
    assert.equal(second.applications.length, 4); assert.equal(second.nextCursor, null);
    const rows = [...first.applications, ...second.applications];
    assert.deepEqual(rows.map(row => row.id), Array.from({ length: 29 }, (_, i) => appId(i)));
    assert.deepEqual(rows.slice(0, 4).map(row => row.status), ['requested', 'active', 'suspended', 'cancelled']);
    assert.equal(rows[1]?.trustClass, 'first_party'); assert.equal(rows[1]?.visibility, 'hidden'); assert.equal(rows[1]?.admission, 'grant_required');
    assert.equal(rows[2]?.trustClass, 'external'); assert.equal(rows[0]?.activatedAt, null);
    assert.equal(rows[1]?.activatedAt, '2026-02-03T04:05:06.000Z');
    assert.deepEqual((await f.readApplications(f.actor, f.ordinary)).applications.map(row => row.id), [appId(99)]);
    await f.pool.query("UPDATE applications SET name='Current stored app',status='cancelled',visibility='hidden',admission='grant_required' WHERE id=$1", [appId(0)]);
    const current = (await f.readApplications(f.actor, f.target)).applications[0]!;
    assert.equal(current.name, 'Current stored app'); assert.equal(current.status, 'cancelled');
    assert.equal(current.visibility, 'hidden'); assert.equal(current.admission, 'grant_required');
    assert.deepEqual(Object.keys(current).sort(), ['activatedAt', 'admission', 'clientId', 'createdAt', 'id', 'name', 'status', 'trustClass', 'visibility']);
  } finally { await f.close(); }
});

test('relationship reads expose allowlisted facts and leave all business records and audits unchanged', async () => {
  const f = await fixture();
  try {
    await organization(f, 0); await application(f, 0);
    await f.pool.query("INSERT INTO iam_subject_links(issuer,subject,person_id) VALUES('https://private-issuer.example.test','private-provider-subject',$1)", [f.target]);
    const snapshot = async () => (await f.pool.query(`SELECT
      (SELECT json_agg(p ORDER BY p.id) FROM persons p) AS persons,
      (SELECT json_agg(m ORDER BY m.organization_id,m.person_id) FROM organization_memberships m) AS memberships,
      (SELECT json_agg(o ORDER BY o.id) FROM organizations o) AS organizations,
      (SELECT json_agg(a ORDER BY a.id) FROM applications a) AS applications,
      (SELECT count(*) FROM operator_audit_events) AS audits,
      (SELECT count(*) FROM application_events) AS application_events,
      (SELECT count(*) FROM organization_events) AS organization_events,
      (SELECT count(*) FROM peer_session_receipts) AS receipts`)).rows[0];
    const before = await snapshot();
    const results = await Promise.all([f.readMemberships(f.actor, f.target), f.readApplications(f.actor, f.target)]);
    const output = JSON.stringify(results);
    for (const secret of ['private-issuer', 'private-provider-subject', 'private-callback', 'private-origin-challenge', 'email', 'provider', 'session']) assert(!output.includes(secret));
    assert.deepEqual(Object.keys(results[0]!).sort(), ['contract', 'memberships', 'nextCursor', 'personId']);
    assert.deepEqual(Object.keys(results[1]!).sort(), ['applications', 'contract', 'nextCursor', 'personId']);
    assert.deepEqual(await snapshot(), before);
  } finally { await f.close(); }
});

test('authority is rechecked when revocation or suspension completes after the initial read gate', async () => {
  const f = await fixture();
  try {
    for (const change of ['revoke', 'suspend'] as const) {
      let entered!: () => void, resume!: () => void;
      const enteredPromise = new Promise<void>(resolve => { entered = resolve; });
      const resumePromise = new Promise<void>(resolve => { resume = resolve; });
      class PausedOperators extends OperatorStore {
        override async require(id: string, permission: OperatorPermission) {
          const roles = await super.require(id, permission);
          entered(); await resumePromise; return roles;
        }
      }
      const store = new PersonRelationshipsStore(f.pool, new PausedOperators(f.pool));
      const reading = change === 'revoke' ? store.memberships(f.actor, f.target, undefined, f.auth) : store.applications(f.actor, f.target, undefined, f.auth);
      await enteredPromise;
      if (change === 'revoke') await manageOperatorRole(f.pool, f.actor, 'revoke', 'support_reader', 'relationship-race-revoke');
      else await f.pool.query("UPDATE persons SET status='suspended' WHERE id=$1", [f.actor]);
      resume();
      await assert.rejects(reading, rejected(403, 'operator_access_denied'));
      if (change === 'revoke') await manageOperatorRole(f.pool, f.actor, 'grant', 'support_reader', 'relationship-race-restore');
    }
  } finally { await f.close(); }
});

test('person relationship reads require the current first-party browser authentication and reject stale, revoked or mismapped bearers', async () => {
  const f = await fixture();
  try {
    for (const read of [f.store.memberships.bind(f.store), f.store.applications.bind(f.store)]) {
      await assert.rejects(read(f.actor, f.target), rejected(401, 'session_ended'));
      for (const replacement of [{ client: 'registered-peer' }, { sid: '' }, { expiresAt: undefined },
        { expiresAt: Math.floor(Date.now() / 1000) }, { issuer: 'https://wrong-issuer.invalid' }, { subject: 'foreign-subject' }]) {
        await assert.rejects(read(f.actor, f.target, undefined, { ...f.auth, ...replacement }), rejected(401, 'session_ended'));
      }
    }
    await f.pool.query("INSERT INTO revoked_oidc_sessions(issuer,sid,expires_at) VALUES($1,$2,now()+interval '1 hour')", [f.auth.issuer, f.auth.sid]);
    await assert.rejects(f.readMemberships(f.actor, f.target), rejected(401, 'session_ended'));
    await assert.rejects(f.readApplications(f.actor, f.target), rejected(401, 'session_ended'));
    await f.pool.query('DELETE FROM revoked_oidc_sessions WHERE issuer=$1 AND sid=$2', [f.auth.issuer, f.auth.sid]);
    const cutoff = f.auth.issuedAt! + 1;
    await f.pool.query('UPDATE persons SET session_not_before=$2 WHERE id=$1', [f.actor, cutoff]);
    for (const read of [f.readMemberships, f.readApplications]) {
      await assert.rejects(read(f.actor, f.target), rejected(401, 'session_ended'));
      await assert.rejects(read(f.actor, f.target, undefined, { ...f.auth, issuedAt: undefined }), rejected(401, 'session_ended'));
      assert.equal((await read(f.actor, f.target, undefined, { ...f.auth, issuedAt: cutoff })).personId, f.target);
    }
  } finally { await f.close(); }
});

test('native queued relationship reads cannot revive old bearers when the authentication cutoff advances before the actor lock', async () => {
  const f = await fixture();
  try {
    for (const read of [f.readMemberships, f.readApplications]) {
      await f.pool.query('UPDATE persons SET session_not_before=0 WHERE id=$1', [f.actor]);
      const blocker = await f.pool.connect();
      let committed = false;
      try {
        await blocker.query('BEGIN');
        const blockerPid = (await blocker.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid;
        await blocker.query('SELECT id FROM persons WHERE id=$1 FOR UPDATE', [f.actor]);
        const queued = read(f.actor, f.target).then(() => null, error => error as unknown);
        let waiting = false;
        for (let attempt = 0; attempt < 200; attempt++) {
          waiting = (await f.pool.query<{ waiting: boolean }>('SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE $1::int=ANY(pg_blocking_pids(pid))) AS waiting', [blockerPid])).rows[0]!.waiting;
          if (waiting) break;
          await delay(10);
        }
        assert.equal(waiting, true, 'The native read must actually be queued on the actor row');
        await blocker.query('UPDATE persons SET session_not_before=$2 WHERE id=$1', [f.actor, f.auth.issuedAt! + 1]);
        await blocker.query('COMMIT'); committed = true;
        assert(rejected(401, 'session_ended')(await queued));
      } finally {
        if (!committed) await blocker.query('ROLLBACK');
        blocker.release();
      }
    }
  } finally { await f.close(); }
});

test('relationship SELECT waits cannot return records after bearer expiry or recorded browser ending', async () => {
  const f = await fixture();
  try {
    await organization(f, 0); await application(f, 0);
    for (const [table, read] of [['organization_memberships', f.readMemberships], ['applications', f.readApplications]] as const) {
      for (const ending of ['expiry', 'revoked-session'] as const) {
        const auth = ending === 'expiry' ? { ...f.auth, expiresAt: Math.floor(Date.now() / 1000) + 2 } : f.auth;
        const blocker = await f.pool.connect();
        let committed = false;
        try {
          await blocker.query('BEGIN');
          const blockerPid = (await blocker.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid;
          await blocker.query(`LOCK TABLE ${table} IN ACCESS EXCLUSIVE MODE`);
          const queued = read(f.actor, f.target, undefined, auth).then(() => null, error => error as unknown);
          let waiting = false;
          for (let attempt = 0; attempt < 200; attempt++) {
            waiting = (await f.pool.query<{ waiting: boolean }>('SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE $1::int=ANY(pg_blocking_pids(pid))) AS waiting', [blockerPid])).rows[0]!.waiting;
            if (waiting) break;
            await delay(10);
          }
          assert.equal(waiting, true, 'The relationship SELECT must actually wait on its source table');
          if (ending === 'expiry') await delay(Math.max(0, auth.expiresAt! * 1000 - Date.now()) + 20);
          else await f.pool.query("INSERT INTO revoked_oidc_sessions(issuer,sid,expires_at) VALUES($1,$2,now()+interval '1 hour')", [auth.issuer, auth.sid]);
          await blocker.query('COMMIT'); committed = true;
          assert(rejected(401, 'session_ended')(await queued), `The ${table} read must deny ${ending} before returning data`);
        } finally {
          if (!committed) await blocker.query('ROLLBACK');
          blocker.release();
          await f.pool.query('DELETE FROM revoked_oidc_sessions WHERE issuer=$1 AND sid=$2', [f.auth.issuer, f.auth.sid]);
        }
      }
    }
  } finally { await f.close(); }
});
