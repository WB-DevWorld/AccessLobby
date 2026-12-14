import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { openIsolatedDatabase } from './isolated-database.js';
import { OrganizationError, OrganizationStore } from '../src/organizations.js';
import { OperatorError } from '../src/operators.js';
import { InvitationLinksStore } from '../src/invitation-links.js';
import type { AuthenticatedSubject } from '../src/auth.js';
import { ApplicationError, ApplicationStore } from '../src/applications.js';
import type { Pool } from 'pg';

// The link route reports its calling-client fence as OperatorError, like invitation-links.test.ts.
const denied = (status: number, code: string) => (error: unknown) =>
  (error instanceof OrganizationError || error instanceof OperatorError) && error.status === status && error.code === code;
async function fixture() {
  const db = await openIsolatedDatabase(), people = Object.fromEntries(['owner', 'admin', 'member', 'outside', 'newcomer'].map(key => [key, randomUUID()]));
  await db.pool.query("INSERT INTO persons(id,status) SELECT unnest($1::uuid[]),'active'", [Object.values(people)]);
  const actors: Record<string, AuthenticatedSubject> = {};
  for (const [name, id] of Object.entries(people)) {
    actors[name] = { issuer: 'https://iam.organization-journeys.example.test/realms/private', subject: randomUUID(), sid: randomUUID(),
      client: 'accesslobby-web', issuedAt: Math.floor(Date.now() / 1000) - 1, expiresAt: Math.floor(Date.now() / 1000) + 300 };
    await db.pool.query('INSERT INTO iam_subject_links(issuer,subject,person_id) VALUES($1,$2,$3)', [actors[name]!.issuer, actors[name]!.subject, id]);
  }
  const store = new OrganizationStore(db.pool), links = new InvitationLinksStore(db.pool);
  const organization = await store.create(people.owner!, 'Organization journey fixture');
  await db.pool.query(`INSERT INTO organization_memberships(organization_id,person_id,role,status)
    VALUES($1,$2,'administrator','active'),($1,$3,'member','active')`, [organization.id, people.admin, people.member]);
  return { ...db, people, actors, store, links, organization };
}
function observedStore(pool: Pool) {
  let reportBackend!: (pid: number) => void;
  const backend = new Promise<number>(resolve => { reportBackend = resolve; });
  const store = new OrganizationStore({ connect: async () => {
    const db = await pool.connect();
    try { reportBackend((await db.query('SELECT pg_backend_pid() AS pid')).rows[0].pid); return db; }
    catch (error) { db.release(); throw error; }
  } } as Pool);
  return { store, backend };
}

async function blockedOn(pool: Awaited<ReturnType<typeof fixture>>['pool'], pid: number, expectedQuery?: string,
  waiter?: { pid: number; relation?: string }) {
  let lastQueries: string[] = [];
  for (let i = 0; i < 200; i++) {
    const result = await pool.query<{ query: string }>(`SELECT a.query FROM pg_stat_activity a
      WHERE a.wait_event_type='Lock' AND $1=ANY(pg_blocking_pids(a.pid))
        AND ($2::int IS NULL OR a.pid=$2)
        AND ($3::regclass IS NULL OR EXISTS(SELECT 1 FROM pg_locks l WHERE l.pid=a.pid
          AND l.locktype='relation' AND l.relation=$3::regclass AND NOT l.granted))`,
    [pid, waiter?.pid ?? null, waiter?.relation ?? null]);
    lastQueries = result.rows.map(row => row.query);
    // Activity query text is snapshotted, whereas blocking and wait state are
    // current. Advance to the expected phase before changing the owned SID;
    // an earlier statement must not satisfy this completion prerequisite.
    if (lastQueries.length && (expectedQuery === undefined || lastQueries.some(query => query.includes(expectedQuery)))) return lastQueries;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error('Expected an actual PostgreSQL organization lock wait: ' + JSON.stringify({ expectedQuery, lastQueries }));
}

test('lock observation waits for its expected phase when native activity query text is snapshotted', async () => {
  const f = await fixture(), blocker = await f.pool.connect(), reader = await f.pool.connect(), observer = await f.pool.connect();
  let pending: Promise<unknown> | undefined;
  try {
    await blocker.query('BEGIN');
    const pid = (await blocker.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
    await blocker.query('LOCK TABLE organization_invitations IN ACCESS EXCLUSIVE MODE');
    const readerPid = (await reader.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
    const precedingQuery = 'SELECT 1 AS preceding_native_query';
    await reader.query(precedingQuery);
    await observer.query('BEGIN');
    assert.equal((await observer.query('SELECT query FROM pg_stat_activity WHERE pid=$1', [readerPid])).rows[0].query, precedingQuery);
    pending = reader.query('SELECT id FROM organization_invitations');
    let actualWait = false;
    for (let i = 0; i < 200; i++) {
      actualWait = !!(await f.pool.query(`SELECT 1 FROM pg_locks WHERE pid=$1
        AND relation='organization_invitations'::regclass AND NOT granted`, [readerPid])).rowCount;
      if (actualWait) break;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.equal(actualWait, true, 'The owned reader must actually wait on the intended relation');
    const mixed = await observer.query('SELECT query FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))', [pid]);
    assert.deepEqual(mixed.rows, [{ query: precedingQuery }], 'Current blocking data can coexist with earlier activity query text');
    let polls = 0;
    const execute = observer.query.bind(observer) as (...args: any[]) => Promise<any>;
    const observedPool = { query: async (...args: any[]) => {
      const result = await execute(...args);
      if (++polls === 1) {
        assert.deepEqual(result.rows, [{ query: precedingQuery }]);
        // Normal pool polls end their statement snapshot automatically. This
        // native control holds one explicitly and releases it after poll one.
        await observer.query('SELECT pg_stat_clear_snapshot()');
      }
      return result;
    } } as Pool;
    const queries = await blockedOn(observedPool, pid, 'organization_invitations', { pid: readerPid, relation: 'organization_invitations' });
    assert(queries.some(query => query.includes('organization_invitations')));
    assert.equal(polls, 2, 'A stale query phase must not be accepted as the target SELECT wait');
  } finally {
    await blocker.query('ROLLBACK'); await observer.query('ROLLBACK'); await pending;
    blocker.release(); reader.release(); observer.release(); await f.close();
  }
});

test('organization mutations cannot commit after the verified client becomes unavailable before their transaction', async () => {
  for (const operation of ['create', 'invite', 'revoke', 'respond', 'role', 'remove', 'leave'] as const) {
    const f = await fixture(), blocker = await f.pool.connect();
    let pending: Promise<PromiseSettledResult<unknown>[]> | undefined;
    try {
      const invitation = operation === 'revoke' || operation === 'respond'
        ? await f.store.invite(f.people.owner!, f.organization.id, f.people.newcomer, 'member', f.actors.owner) : null;
      await f.pool.query(`INSERT INTO applications(id,client_id,name,owner_person_id,redirect_uri,logout_uri,visibility,
        admission,status,trust_class,activated_at,origin_challenge,origin_verified_at)
        VALUES($1,'accesslobby-web','Owned client-state fixture',$2,'https://client-state.example.test/callback',
          'https://client-state.example.test/','hidden','authenticated_open','active','first_party',now(),'owned-proof',now())`,
      [randomUUID(), f.people.owner]);
      const snapshot = async () => Promise.all(['organizations', 'organization_memberships', 'organization_invitations', 'organization_events']
        .map(async table => (await f.pool.query(`SELECT * FROM ${table} ORDER BY ${table === 'organization_memberships' ? 'organization_id,person_id' : 'id'}`)).rows));
      const before = await snapshot();
      const name = operation === 'respond' ? 'newcomer' : operation === 'leave' ? 'member' : 'owner';
      const person = f.people[name]!, actor = f.actors[name]!;
      await blocker.query('BEGIN');
      const pid = (await blocker.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
      // Model invalidation after the HTTP token/identity preflight. Both the old
      // organization/person path and the new client fence must really queue.
      await blocker.query("UPDATE applications SET status='suspended' WHERE client_id='accesslobby-web'");
      await blocker.query('SELECT id FROM organizations WHERE id=$1 FOR UPDATE', [f.organization.id]);
      await blocker.query('SELECT id FROM persons WHERE id=$1 FOR UPDATE', [person]);
      const work = operation === 'create' ? f.store.create(person, 'Client-invalidation fixture', actor) :
        operation === 'invite' ? f.store.invite(person, f.organization.id, f.people.newcomer, 'member', actor) :
        operation === 'revoke' ? f.store.revoke(person, f.organization.id, invitation!.id, actor) :
        operation === 'respond' ? f.links.respond(person, actor, invitation!.id, { decision: 'accept' }) :
        operation === 'role' ? f.store.changeRole(person, f.organization.id, f.people.member!, 'administrator', actor) :
        f.store.leaveOrRemove(person, f.organization.id, f.people.member!, actor);
      pending = Promise.allSettled([work]);
      await blockedOn(f.pool, pid);
      await blocker.query('COMMIT');
      const result = (await pending)[0]!;
      assert.equal(result.status, 'rejected', `${operation} must not commit with an unavailable client`);
      if (result.status === 'rejected') assert(denied(401, 'session_ended')(result.reason), operation);
      assert.deepEqual(await snapshot(), before, `${operation} must leave organization state and events unchanged`);
    } finally { await blocker.query('ROLLBACK'); blocker.release(); await pending; await f.close(); }
  }
});

test('a valid organization transaction holds its client fence until the event and mutation commit', async () => {
  const f = await fixture(), blocker = await f.pool.connect(), invalidator = await f.pool.connect();
  let pending: Promise<unknown> | undefined, invalidation: Promise<unknown> | undefined;
  try {
    await f.pool.query(`INSERT INTO applications(id,client_id,name,owner_person_id,redirect_uri,logout_uri,visibility,
      admission,status,trust_class,activated_at,origin_challenge,origin_verified_at)
      VALUES($1,'accesslobby-web','Owned serialized client fixture',$2,'https://serialized-client.example.test/callback',
        'https://serialized-client.example.test/','hidden','authenticated_open','active','first_party',now(),'owned-proof',now())`,
    [randomUUID(), f.people.owner]);
    await blocker.query('BEGIN');
    const pid = (await blocker.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
    await blocker.query('LOCK TABLE organization_events IN ACCESS EXCLUSIVE MODE');
    const observed = observedStore(f.pool);
    pending = observed.store.invite(f.people.owner!, f.organization.id, f.people.newcomer, 'member', f.actors.owner);
    assert((await blockedOn(f.pool, pid, 'INSERT INTO organization_events',
      { pid: await observed.backend, relation: 'organization_events' })).some(query => query.includes('INSERT INTO organization_events')));
    const invalidatorPid = (await invalidator.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
    let invalidationFinished = false;
    invalidation = invalidator.query("UPDATE applications SET status='suspended' WHERE client_id='accesslobby-web'")
      .then(value => { invalidationFinished = true; return value; });
    let clientWaiting = false;
    for (let i = 0; i < 200 && !invalidationFinished; i++) {
      clientWaiting = !!(await f.pool.query(`SELECT 1 FROM pg_stat_activity WHERE wait_event_type='Lock'
        AND cardinality(pg_blocking_pids(pid))>0 AND pid=$1`, [invalidatorPid])).rowCount;
      if (clientWaiting) break;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.equal(clientWaiting, true, 'Client invalidation must wait for the already-authorized organization commit');
    assert.equal(invalidationFinished, false);
    await blocker.query('COMMIT');
    const invitation = await pending as { id: string };
    await invalidation;
    assert.equal((await f.pool.query('SELECT status FROM organization_invitations WHERE id=$1', [invitation.id])).rows[0].status, 'pending');
    assert.equal((await f.pool.query("SELECT count(*)::int AS n FROM organization_events WHERE action='invitation.created'")).rows[0].n, 1);
    await assert.rejects(f.store.list(f.people.owner!, f.actors.owner), denied(401, 'session_ended'));
  } finally {
    await blocker.query('ROLLBACK'); blocker.release();
    await pending; await invalidation; invalidator.release(); await f.close();
  }
});

test('organization writes queued behind their organization lock cannot use authentication from before a resumed account cutoff', async () => {
  const f = await fixture(), blocker = await f.pool.connect(); try {
    const before = (await f.pool.query('SELECT count(*) FROM organization_invitations')).rows[0].count;
    await blocker.query('BEGIN'); const pid = (await blocker.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
    await blocker.query('SELECT id FROM organizations WHERE id=$1 FOR UPDATE', [f.organization.id]);
    const waiting = Promise.allSettled([f.store.invite(f.people.owner!, f.organization.id, f.people.newcomer, 'member', f.actors.owner)]);
    await blockedOn(f.pool, pid);
    await f.pool.query('UPDATE persons SET session_not_before=$2 WHERE id=$1', [f.people.owner, f.actors.owner!.issuedAt! + 1]);
    await blocker.query('COMMIT');
    const result = (await waiting)[0]!; assert.equal(result.status, 'rejected');
    if (result.status === 'rejected') assert(denied(401, 'session_ended')(result.reason));
    assert.equal((await f.pool.query('SELECT count(*) FROM organization_invitations')).rows[0].count, before);
  } finally { await blocker.query('ROLLBACK'); blocker.release(); await f.close(); }
});

test('verified organization journey preserves owner/admin limits, direct responses, departed contexts and independent app entry', async () => {
  const f = await fixture(); try {
    const owner = f.people.owner!, admin = f.people.admin!, member = f.people.member!, outside = f.people.outside!;
    const org = await f.store.create(owner, 'Complete native journey', f.actors.owner);
    await assert.rejects(f.store.detail(outside, org.id, f.actors.outside), denied(404, 'organization_not_found'));
    const invitation = await f.store.invite(owner, org.id, admin, 'administrator', f.actors.owner);
    assert.equal((await f.links.get(admin, f.actors.admin!, invitation.id)).canRespond, true);
    await f.links.respond(admin, f.actors.admin!, invitation.id, { decision: 'accept' });
    const revoked = await f.store.invite(admin, org.id, outside, 'member', f.actors.admin);
    await f.store.revoke(admin, org.id, revoked.id, f.actors.admin);
    assert.equal((await f.links.get(outside, f.actors.outside!, revoked.id)).invitation.status, 'revoked');
    await assert.rejects(f.store.invite(admin, org.id, member, 'administrator', f.actors.admin), denied(403, 'membership_permission_denied'));
    const ordinary = await f.store.invite(admin, org.id, member, 'member', f.actors.admin);
    await f.links.respond(member, f.actors.member!, ordinary.id, { decision: 'accept' });
    await assert.rejects(f.store.changeRole(admin, org.id, member, 'owner', f.actors.admin), denied(403, 'membership_permission_denied'));
    await assert.rejects(f.store.invite(member, org.id, outside, 'member', f.actors.member), denied(403, 'membership_permission_denied'));
    const app = new ApplicationStore(f.pool, []), appId = randomUUID(), client = 'organization-independent-' + randomUUID();
    await f.pool.query(`INSERT INTO applications(id,client_id,name,owner_person_id,redirect_uri,logout_uri,visibility,admission,status,trust_class,
      activated_at,origin_challenge,origin_verified_at) VALUES($1,$2,'Independent app',$3,'https://organization-app.example.test/callback',
      'https://organization-app.example.test/','hidden','grant_required','active','first_party',now(),'synthetic-proof',now())`, [appId, client, owner]);
    await assert.rejects(app.entry(member, client), (error: unknown) => error instanceof ApplicationError && error.code === 'application_entry_denied');
    await app.grant(owner, appId, member, undefined, f.actors.owner);
    await f.store.leaveOrRemove(admin, org.id, member, f.actors.admin);
    assert(!(await f.store.activeMemberships(member, { ...f.actors.member!, client: 'approved-peer' })).some(row => row.id === org.id));
    assert.equal((await app.entry(member, client)).admitted, true, 'Membership removal must not silently revoke an independent app grant');
    await assert.rejects(f.store.detail(member, org.id, f.actors.member), denied(404, 'organization_not_found'));
    await f.store.changeRole(owner, org.id, admin, 'owner', f.actors.owner);
    await f.store.leaveOrRemove(owner, org.id, owner, f.actors.owner);
    await assert.rejects(f.store.leaveOrRemove(admin, org.id, admin, f.actors.admin), denied(409, 'last_owner'));
    await assert.rejects(f.store.changeRole(admin, org.id, admin, 'member', f.actors.admin), denied(409, 'last_owner'));
    assert(!(await f.store.list(owner, f.actors.owner)).contexts.some(row => row.type === 'organization' && row.id === org.id));
  } finally { await f.close(); }
});

test('concurrent owner departures serialize and another owner suspended before the lock cannot satisfy the last-owner rule', async () => {
  const f = await fixture(), blocker = await f.pool.connect(); try {
    await f.store.changeRole(f.people.owner!, f.organization.id, f.people.admin!, 'owner', f.actors.owner);
    const outcomes = await Promise.allSettled([f.store.leaveOrRemove(f.people.owner!, f.organization.id, f.people.owner!, f.actors.owner),
      f.store.leaveOrRemove(f.people.admin!, f.organization.id, f.people.admin!, f.actors.admin)]);
    assert.equal(outcomes.filter(row => row.status === 'fulfilled').length, 1);
    assert(outcomes.some(row => row.status === 'rejected' && denied(409, 'last_owner')(row.reason)));
    const owners = (await f.pool.query("SELECT person_id FROM organization_memberships WHERE organization_id=$1 AND role='owner' AND status='active'", [f.organization.id])).rows;
    assert.equal(owners.length, 1);
    // Restore only this owned fixture's departed membership for the separate wait case.
    await f.pool.query("UPDATE organization_memberships SET status='active',role='owner' WHERE organization_id=$1 AND person_id=ANY($2::uuid[])", [f.organization.id, [f.people.owner, f.people.admin]]);
    await blocker.query('BEGIN'); const pid = (await blocker.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
    await blocker.query('SELECT id FROM organizations WHERE id=$1 FOR UPDATE', [f.organization.id]);
    const queued = Promise.allSettled([f.store.leaveOrRemove(f.people.owner!, f.organization.id, f.people.owner!, f.actors.owner)]);
    await blockedOn(f.pool, pid);
    await f.pool.query("UPDATE persons SET status='suspended' WHERE id=$1", [f.people.admin]);
    await blocker.query('COMMIT');
    const result = (await queued)[0]!; assert.equal(result.status, 'rejected'); if (result.status === 'rejected') assert(denied(409, 'last_owner')(result.reason));
  } finally { await blocker.query('ROLLBACK'); blocker.release(); await f.close(); }
});

test('all organization writes roll back when their verified SID ends during an actual event-table wait', async () => {
  for (const operation of ['create', 'invite', 'revoke', 'role', 'remove', 'leave'] as const) {
    const f = await fixture(), blocker = await f.pool.connect(); try {
      const invitation = operation === 'revoke' ? await f.store.invite(f.people.owner!, f.organization.id, f.people.newcomer, 'member', f.actors.owner) : null;
      const snapshot = async () => Promise.all(['organizations', 'organization_memberships', 'organization_invitations', 'organization_events'].map(async table =>
        (await f.pool.query(`SELECT * FROM ${table} ORDER BY ${table === 'organization_memberships' ? 'organization_id,person_id' : 'id'}`)).rows));
      const before = await snapshot();
      await blocker.query('BEGIN'); const pid = (await blocker.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
      await blocker.query('LOCK TABLE organization_events IN ACCESS EXCLUSIVE MODE');
      const name = operation === 'leave' ? 'member' : 'owner', actor = f.actors[name]!;
      const observed = observedStore(f.pool), store = observed.store;
      const work = operation === 'create' ? store.create(f.people.owner!, 'SID-ending organization', actor) :
        operation === 'invite' ? store.invite(f.people.owner!, f.organization.id, f.people.newcomer, 'member', actor) :
        operation === 'revoke' ? store.revoke(f.people.owner!, f.organization.id, invitation!.id, actor) :
        operation === 'role' ? store.changeRole(f.people.owner!, f.organization.id, f.people.member!, 'administrator', actor) :
        store.leaveOrRemove(f.people[name]!, f.organization.id, f.people.member!, actor);
      const queued = Promise.allSettled([work]);
      assert((await blockedOn(f.pool, pid, 'INSERT INTO organization_events',
        { pid: await observed.backend, relation: 'organization_events' })).some(query => query.includes('INSERT INTO organization_events')), operation);
      await f.pool.query("INSERT INTO revoked_oidc_sessions(issuer,sid,expires_at) VALUES($1,$2,clock_timestamp()+interval '1 hour')", [actor.issuer, actor.sid]);
      await blocker.query('COMMIT');
      const result = (await queued)[0]!; assert.equal(result.status, 'rejected', operation);
      if (result.status === 'rejected') assert(denied(401, 'session_ended')(result.reason), operation);
      assert.deepEqual(await snapshot(), before, operation);
    } finally { await blocker.query('ROLLBACK'); blocker.release(); await f.close(); }
  }
});

test('contexts, roster detail and approved peer membership reads reject a SID ended during a real private SELECT wait', async () => {
  for (const operation of ['contexts', 'detail', 'peer'] as const) {
    const f = await fixture(), blocker = await f.pool.connect(); try {
      const table = operation === 'peer' ? 'organization_memberships' : 'organization_invitations';
      await blocker.query('BEGIN'); const pid = (await blocker.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
      await blocker.query(`LOCK TABLE ${table} IN ACCESS EXCLUSIVE MODE`);
      const auth = { ...f.actors.owner!, client: operation === 'peer' ? 'approved-peer' : 'accesslobby-web' };
      const observed = observedStore(f.pool), store = observed.store;
      const queued = Promise.allSettled([operation === 'contexts' ? store.list(f.people.owner!, auth) :
        operation === 'detail' ? store.detail(f.people.owner!, f.organization.id, auth) : store.activeMemberships(f.people.owner!, auth)]);
      const waitingQueries = await blockedOn(f.pool, pid, table, { pid: await observed.backend, relation: table });
      assert(waitingQueries.some(query => query.includes(table)), JSON.stringify({ operation, table, waitingQueries }));
      await f.pool.query("INSERT INTO revoked_oidc_sessions(issuer,sid,expires_at) VALUES($1,$2,clock_timestamp()+interval '1 hour')", [auth.issuer, auth.sid]);
      await blocker.query('COMMIT');
      const result = (await queued)[0]!; assert.equal(result.status, 'rejected', operation);
      if (result.status === 'rejected') assert(denied(401, 'session_ended')(result.reason), operation);
    } finally { await blocker.query('ROLLBACK'); blocker.release(); await f.close(); }
  }
});

test('organization authority checks target status under sorted person locks, current bearer, peer boundaries and real expiry', async () => {
  const f = await fixture(), blocker = await f.pool.connect(); try {
    for (const auth of [{ ...f.actors.owner!, subject: 'foreign-subject' }, { ...f.actors.owner!, expiresAt: 0 }, { ...f.actors.owner!, sid: undefined }])
      await assert.rejects(f.store.list(f.people.owner!, auth), denied(401, 'session_ended'));
    await assert.rejects(f.store.list(f.people.owner!, { ...f.actors.owner!, client: 'approved-peer' }), denied(403, 'first_party_only'));
    assert((await f.store.activeMemberships(f.people.owner!, { ...f.actors.owner!, client: 'approved-peer' })).some(row => row.id === f.organization.id));
    await blocker.query('BEGIN'); const pid = (await blocker.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
    await blocker.query('SELECT id FROM persons WHERE id=$1 FOR UPDATE', [f.people.newcomer]);
    const queued = Promise.allSettled([f.store.invite(f.people.owner!, f.organization.id, f.people.newcomer, 'member', f.actors.owner)]);
    await blockedOn(f.pool, pid);
    await blocker.query("UPDATE persons SET status='suspended' WHERE id=$1", [f.people.newcomer]); await blocker.query('COMMIT');
    const result = (await queued)[0]!; assert.equal(result.status, 'rejected'); if (result.status === 'rejected') assert(denied(404, 'person_not_found')(result.reason));
    await blocker.query('BEGIN'); await blocker.query('LOCK TABLE organization_invitations IN ACCESS EXCLUSIVE MODE');
    // Two, not one: rounding down can leave almost no time to reach the lock first.
    const expiring = { ...f.actors.owner!, expiresAt: Math.floor(Date.now() / 1000) + 2 };
    const observed = observedStore(f.pool);
    const expired = Promise.allSettled([observed.store.list(f.people.owner!, expiring)]);
    await blockedOn(f.pool, pid, 'organization_invitations', { pid: await observed.backend, relation: 'organization_invitations' });
    await new Promise(resolve => setTimeout(resolve, Math.max(0, expiring.expiresAt * 1000 - Date.now()) + 30));
    await blocker.query('COMMIT');
    const deadline = (await expired)[0]!; assert.equal(deadline.status, 'rejected'); if (deadline.status === 'rejected') assert(denied(401, 'session_ended')(deadline.reason));
  } finally { await blocker.query('ROLLBACK'); blocker.release(); await f.close(); }
});

test('organization person locking does not invert a concurrent sorted status transition', async () => {
  const f = await fixture(), blocker = await f.pool.connect(); try {
    const sorted = Object.entries(f.people).sort((a, b) => a[1].localeCompare(b[1]));
    const [targetName, target] = sorted[0]!, [actorName, actor] = sorted.at(-1)!;
    const org = await f.store.create(actor, 'Deterministic lock order', f.actors[actorName]);
    await blocker.query('BEGIN'); await blocker.query("SET LOCAL statement_timeout='1500ms'");
    const pid = (await blocker.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
    await blocker.query('SELECT id FROM persons WHERE id=$1 FOR UPDATE', [target]);
    const queued = Promise.allSettled([f.store.invite(actor, org.id, target, 'member', f.actors[actorName])]);
    assert((await blockedOn(f.pool, pid, 'ORDER BY id FOR SHARE')).some(query => query.includes('ORDER BY id FOR SHARE')));
    // The organization transaction must be waiting on the lower target before
    // locking its higher actor. The status transaction can therefore finish.
    await blocker.query('SELECT id FROM persons WHERE id=$1 FOR UPDATE', [actor]);
    await blocker.query("UPDATE persons SET status='suspended' WHERE id=$1", [target]); await blocker.query('COMMIT');
    const result = (await queued)[0]!; assert.equal(result.status, 'rejected', targetName);
    if (result.status === 'rejected') assert(denied(404, 'person_not_found')(result.reason));
  } finally { await blocker.query('ROLLBACK'); blocker.release(); await f.close(); }
});
