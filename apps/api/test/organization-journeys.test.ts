import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { openIsolatedDatabase } from './isolated-database.js';
import { OrganizationError, OrganizationStore } from '../src/organizations.js';
import { InvitationLinksStore } from '../src/invitation-links.js';
import type { AuthenticatedSubject } from '../src/auth.js';
import { ApplicationError, ApplicationStore } from '../src/applications.js';

const denied = (status: number, code: string) => (error: unknown) => error instanceof OrganizationError && error.status === status && error.code === code;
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
async function blockedOn(pool: Awaited<ReturnType<typeof fixture>>['pool'], pid: number) {
  for (let i = 0; i < 200; i++) {
    const result = await pool.query<{ query: string }>('SELECT query FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))', [pid]);
    if (result.rows.length) return result.rows.map(row => row.query);
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error('Expected an actual PostgreSQL organization lock wait');
}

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
      const work = operation === 'create' ? f.store.create(f.people.owner!, 'SID-ending organization', actor) :
        operation === 'invite' ? f.store.invite(f.people.owner!, f.organization.id, f.people.newcomer, 'member', actor) :
        operation === 'revoke' ? f.store.revoke(f.people.owner!, f.organization.id, invitation!.id, actor) :
        operation === 'role' ? f.store.changeRole(f.people.owner!, f.organization.id, f.people.member!, 'administrator', actor) :
        f.store.leaveOrRemove(f.people[name]!, f.organization.id, f.people.member!, actor);
      const queued = Promise.allSettled([work]);
      assert((await blockedOn(f.pool, pid)).some(query => query.includes('INSERT INTO organization_events')), operation);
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
      const queued = Promise.allSettled([operation === 'contexts' ? f.store.list(f.people.owner!, auth) :
        operation === 'detail' ? f.store.detail(f.people.owner!, f.organization.id, auth) : f.store.activeMemberships(f.people.owner!, auth)]);
      assert((await blockedOn(f.pool, pid)).some(query => query.includes(table)));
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
    const expiring = { ...f.actors.owner!, expiresAt: Math.floor(Date.now() / 1000) + 1 };
    const expired = Promise.allSettled([f.store.list(f.people.owner!, expiring)]); await blockedOn(f.pool, pid);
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
    assert((await blockedOn(f.pool, pid)).some(query => query.includes('ORDER BY id FOR SHARE')));
    // The organization transaction must be waiting on the lower target before
    // locking its higher actor. The status transaction can therefore finish.
    await blocker.query('SELECT id FROM persons WHERE id=$1 FOR UPDATE', [actor]);
    await blocker.query("UPDATE persons SET status='suspended' WHERE id=$1", [target]); await blocker.query('COMMIT');
    const result = (await queued)[0]!; assert.equal(result.status, 'rejected', targetName);
    if (result.status === 'rejected') assert(denied(404, 'person_not_found')(result.reason));
  } finally { await blocker.query('ROLLBACK'); blocker.release(); await f.close(); }
});
