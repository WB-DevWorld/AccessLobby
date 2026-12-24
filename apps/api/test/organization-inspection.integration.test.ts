import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import type { AuthenticatedSubject } from '../src/auth.js';
import { openIsolatedDatabase } from './isolated-database.js';
import { OrganizationInspectionStore } from '../src/organization-inspection.js';
import { OperatorError, OperatorStore, type OperatorPermission, type OperatorRole } from '../src/operators.js';
import { OrganizationStore } from '../src/organizations.js';
import { manageOperatorRole } from '../src/manage-operator.js';

const live = { skip: !process.env.TEST_DATABASE_URL };
const rejected = (status: number, code: string) => (error: unknown) =>
  error instanceof OperatorError && error.status === status && error.code === code;
const personId = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const invitationId = (n: number) => `20000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

async function fixture() {
  const database = await openIsolatedDatabase();
  const { pool } = database;
  const owner = '00000000-0000-4000-8000-000000000001';
  const actor = randomUUID();
  for (const person of [owner, actor]) await pool.query("INSERT INTO persons(id,status) VALUES($1,'active')", [person]);
  const organization = await new OrganizationStore(pool).create(owner, 'Organization investigation fixture');
  const operators = new OperatorStore(pool);
  await manageOperatorRole(pool, actor, 'grant', 'support_reader', 'organization-inspection-fixture');
  const auth: AuthenticatedSubject = { issuer: 'https://roster.fixture.invalid', subject: `subject-${actor}`, client: 'accesslobby-web',
    sid: 'operator-roster-browser', issuedAt: Math.floor(Date.now() / 1000), expiresAt: Math.floor(Date.now() / 1000) + 600 };
  await pool.query('INSERT INTO iam_subject_links(issuer,subject,person_id) VALUES($1,$2,$3)', [auth.issuer, auth.subject, actor]);
  const store = new OrganizationInspectionStore(pool, operators);
  const members = (person: string, id: unknown, query?: unknown, authentication = auth) => store.members(person, id, query, authentication);
  return { ...database, owner, actor, organization, store, auth, members };
}

test('organization inspection requires a current explicit read grant before record or cursor validation', live, async () => {
  const f = await fixture();
  try {
    for (const actor of [f.owner, randomUUID(), 'not-a-person', { personId: f.owner, roles: ['support_reader'] } as unknown as string]) {
      await assert.rejects(f.store.detail(actor, f.organization.id), rejected(403, 'operator_access_denied'));
      await assert.rejects(f.store.detail(actor, 'invalid-org'), rejected(403, 'operator_access_denied'));
      await assert.rejects(f.members(actor, f.organization.id, 'bad-cursor'), rejected(403, 'operator_access_denied'));
      await assert.rejects(f.store.invitations(actor, f.organization.id), rejected(403, 'operator_access_denied'));
      await assert.rejects(f.store.events(actor, f.organization.id), rejected(403, 'operator_access_denied'));
    }
    for (const id of ['invalid', null, [], randomUUID()]) {
      for (const read of [f.store.detail.bind(f.store), f.members, f.store.invitations.bind(f.store), f.store.events.bind(f.store)]) {
        await assert.rejects(read(f.actor, id), rejected(404, 'organization_not_found'));
      }
    }
    for (const role of ['application_reviewer', 'identity_operator', 'application_operator'] as OperatorRole[]) {
      const actor = randomUUID();
      await f.pool.query("INSERT INTO persons(id,status) VALUES($1,'active')", [actor]);
      await manageOperatorRole(f.pool, actor, 'grant', role, `inspect-${role}`);
      assert.equal((await f.store.detail(actor, f.organization.id)).organization.id, f.organization.id);
    }
    await manageOperatorRole(f.pool, f.actor, 'revoke', 'support_reader', 'organization-inspection-revoked');
    await assert.rejects(f.members(f.actor, f.organization.id), rejected(403, 'operator_access_denied'));
    await manageOperatorRole(f.pool, f.actor, 'grant', 'support_reader', 'organization-inspection-restored');
    await f.pool.query("UPDATE persons SET status='suspended' WHERE id=$1", [f.actor]);
    await assert.rejects(f.store.detail(f.actor, f.organization.id), rejected(403, 'operator_access_denied'));
    await assert.rejects(f.store.invitations(f.actor, f.organization.id), rejected(403, 'operator_access_denied'));
    await assert.rejects(f.store.events(f.actor, f.organization.id), rejected(403, 'operator_access_denied'));
  } finally { await f.close(); }
});

test('organization member paging retains separate person and membership states and truthful aggregate counts', live, async () => {
  const f = await fixture();
  try {
    for (let i = 0; i < 30; i++) {
      await f.pool.query('INSERT INTO persons(id,status) VALUES($1,$2)', [personId(i), i === 1 ? 'suspended' : 'active']);
      await f.pool.query(`INSERT INTO organization_memberships(organization_id,person_id,role,status,joined_at,ended_at)
        VALUES($1,$2,$3,$4,'2026-01-02T03:04:05Z',$5)`, [f.organization.id, personId(i), i === 0 ? 'owner' : i === 1 ? 'administrator' : 'member',
        i === 2 ? 'left' : i === 3 ? 'removed' : 'active', i === 2 || i === 3 ? '2026-02-03T04:05:06Z' : null]);
    }
    const other = await new OrganizationStore(f.pool).create(f.actor, 'Other organization remains isolated');
    const first = await f.members(f.actor, f.organization.id.toUpperCase());
    const second = await f.members(f.actor, f.organization.id, { after: first.nextCursor });
    assert.equal(first.members.length, 25); assert.equal(first.nextCursor, personId(23));
    assert.equal(second.members.length, 6); assert.equal(second.nextCursor, null);
    const rows = [...first.members, ...second.members];
    assert.deepEqual(rows.map(row => row.personId), [f.owner, ...Array.from({ length: 30 }, (_, i) => personId(i))]);
    assert.equal(rows.find(row => row.personId === personId(1))?.membershipStatus, 'active');
    assert.equal(rows.find(row => row.personId === personId(1))?.personStatus, 'suspended');
    assert.equal(rows.find(row => row.personId === personId(2))?.membershipStatus, 'left');
    assert.equal(rows.find(row => row.personId === personId(3))?.membershipStatus, 'removed');
    assert.equal(rows.find(row => row.personId === personId(2))?.endedAt, '2026-02-03T04:05:06.000Z');
    assert.equal(rows.find(row => row.personId === personId(4))?.endedAt, null);
    assert.deepEqual((await f.members(f.actor, other.id)).members.map(row => row.personId), [f.actor]);
    await f.pool.query("UPDATE organizations SET status='suspended' WHERE id=$1", [f.organization.id]);
    const { organization } = await f.store.detail(f.actor, f.organization.id);
    assert.equal(organization.status, 'suspended'); assert.equal(organization.createdByPersonId, f.owner);
    assert.equal(organization.activeMemberCount, 28); assert.equal(organization.activeOwnerCount, 2);
    assert.equal(organization.totalMembershipCount, 31); assert.equal(organization.totalInvitationCount, 0);
    assert.deepEqual(Object.keys(organization).sort(), ['activeMemberCount', 'activeOwnerCount', 'businessCategory', 'contacts', 'createdAt', 'createdByPersonId', 'directory', 'id', 'name', 'organizationType', 'status', 'totalInvitationCount', 'totalMembershipCount', 'typeDeclaredAt', 'typeDeclaredByPersonId', 'typeStatus']);
    assert.equal((await f.members(f.actor, f.organization.id, { after: personId(99) })).members.length, 0);
  } finally { await f.close(); }
});

test('invitation paging preserves pending expiry, recorded decisions and revocation without exposing invitation credentials', live, async () => {
  const f = await fixture();
  try {
    for (let i = 0; i < 29; i++) {
      await f.pool.query("INSERT INTO persons(id,status) VALUES($1,'active')", [personId(i)]);
      const status = i === 0 || i > 3 ? 'pending' : i === 1 ? 'accepted' : i === 2 ? 'declined' : 'revoked';
      await f.pool.query(`INSERT INTO organization_invitations(id,organization_id,invited_person_id,invited_by,role,status,expires_at,created_at,decided_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,'2026-01-01T00:00:00Z',$8)`, [invitationId(i), f.organization.id, personId(i), f.owner,
        i % 2 ? 'administrator' : 'member', status, i === 0 || i === 3 ? '2020-01-01T00:00:00Z' : '2099-01-01T00:00:00Z',
        status === 'pending' ? null : '2026-01-02T00:00:00Z']);
    }
    const other = await new OrganizationStore(f.pool).create(f.actor, 'Invitation scope fixture');
    await f.pool.query(`INSERT INTO organization_invitations(id,organization_id,invited_person_id,invited_by,role,status,expires_at)
      VALUES($1,$2,$3,$4,'member','pending','2099-01-01T00:00:00Z')`, [randomUUID(), other.id, f.owner, f.actor]);
    const first = await f.store.invitations(f.actor, f.organization.id);
    const second = await f.store.invitations(f.actor, f.organization.id, first.nextCursor);
    assert.equal(first.invitations.length, 25); assert.equal(first.nextCursor, invitationId(24));
    assert.equal(second.nextCursor, null); assert.equal(second.invitations.length, 4);
    const rows = [...first.invitations, ...second.invitations];
    assert.deepEqual(rows.map(row => row.id), Array.from({ length: 29 }, (_, i) => invitationId(i)));
    assert.equal(rows[0]?.status, 'pending'); assert.equal(rows[0]?.pendingExpired, true); assert.equal(rows[0]?.decidedAt, null);
    assert.equal(rows[1]?.status, 'accepted'); assert.equal(rows[1]?.pendingExpired, false);
    assert.equal(rows[2]?.status, 'declined'); assert.equal(rows[3]?.status, 'revoked'); assert.equal(rows[3]?.pendingExpired, false);
    assert.equal(rows[4]?.pendingExpired, false); assert.equal(rows[3]?.decidedAt, '2026-01-02T00:00:00.000Z');
    assert.equal((await f.store.detail(f.actor, f.organization.id)).organization.totalInvitationCount, 29);
    assert.deepEqual(Object.keys(rows[0]!).sort(), ['createdAt', 'decidedAt', 'expiresAt', 'id', 'invitedByPersonId', 'pendingExpired', 'personId', 'role', 'status']);
  } finally { await f.close(); }
});

test('queued invitation inspection evaluates expiry when its records become readable rather than at transaction start', live, async () => {
  const f = await fixture(), blocker = await f.pool.connect();
  let held = false;
  try {
    const recipients = [randomUUID(), randomUUID(), randomUUID()];
    await f.pool.query("INSERT INTO persons(id,status) SELECT unnest($1::uuid[]),'active'", [recipients]);
    const [expiring, future, accepted] = [randomUUID(), randomUUID(), randomUUID()];
    for (const [index, id] of [expiring, future, accepted].entries()) {
      await f.pool.query(`INSERT INTO organization_invitations(id,organization_id,invited_person_id,invited_by,role,status,expires_at,decided_at)
        VALUES($1,$2,$3,$4,'member',$5,clock_timestamp()+interval '1 day',
          CASE WHEN $5='accepted' THEN clock_timestamp() END)`,
      [id, f.organization.id, recipients[index], f.owner, index === 2 ? 'accepted' : 'pending']);
    }
    await blocker.query('BEGIN'); held = true;
    const pid = (await blocker.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid;
    await blocker.query('LOCK TABLE organization_invitations IN ACCESS EXCLUSIVE MODE');
    const pending = f.store.invitations(f.actor, f.organization.id, undefined, f.auth);
    let waiting = false;
    for (let attempt = 0; attempt < 200; attempt++) {
      waiting = (await f.pool.query<{ waiting: boolean }>(`SELECT EXISTS(SELECT 1 FROM pg_stat_activity
        WHERE $1::int=ANY(pg_blocking_pids(pid))) AS waiting`, [pid])).rows[0]!.waiting;
      if (waiting) break;
      await delay(5);
    }
    assert.equal(waiting, true, 'The actual invitation SELECT must wait on its source table');
    // This deadline is after the waiting reader's BEGIN and before its SELECT
    // can read the rows. No simulated clock or arbitrary sleep is involved.
    await blocker.query('UPDATE organization_invitations SET expires_at=clock_timestamp() WHERE id=ANY($1::uuid[])', [[expiring, accepted]]);
    await blocker.query('COMMIT'); held = false;
    const result = await pending;
    const rows = new Map(result.invitations.map(row => [row.id, row]));
    assert.equal(rows.get(expiring!)?.pendingExpired, true);
    assert.equal(rows.get(expiring!)?.status, 'pending');
    assert.equal(rows.get(future!)?.pendingExpired, false);
    assert.equal(rows.get(accepted!)?.pendingExpired, false);
    assert.equal(rows.get(accepted!)?.status, 'accepted');
    const stored = await f.pool.query<{ id: string; status: string }>('SELECT id,status FROM organization_invitations ORDER BY id');
    assert.equal(stored.rows.length, 3, 'The inspection creates no invitation or membership');
    assert.equal(stored.rows.find(row => row.id === expiring)?.status, 'pending', 'Expiry remains a read projection');
    assert.equal((await f.pool.query('SELECT 1 FROM organization_memberships WHERE organization_id=$1 AND person_id=ANY($2::uuid[])',
      [f.organization.id, recipients])).rowCount, 0);
  } finally {
    if (held) await blocker.query('ROLLBACK');
    blocker.release(); await f.close();
  }
});

test('organization event paging is newest-first, scoped and safely labels unknown stored event types', live, async () => {
  const f = await fixture();
  try {
    const other = await new OrganizationStore(f.pool).create(f.actor, 'Other history');
    const ids: string[] = [];
    for (let i = 0; i < 31; i++) {
      const event = await f.pool.query<{ id: string }>(`INSERT INTO organization_events(organization_id,actor_person_id,target_person_id,action,occurred_at)
        VALUES($1,$2,$3,$4,'2026-01-01T00:00:00Z') RETURNING id`, [f.organization.id, f.owner, i % 2 ? f.owner : null,
        i === 30 ? 'private-provider-subject-canary@example.test' : i % 2 ? 'invitation.revoked' : 'membership.removed']);
      ids.push(event.rows[0]!.id);
    }
    const first = await f.store.events(f.actor, f.organization.id);
    const second = await f.store.events(f.actor, f.organization.id, first.nextCursor);
    assert.equal(first.events.length, 25); assert.equal(second.events.length, 7); assert.equal(second.nextCursor, null);
    const rows = [...first.events, ...second.events];
    assert.deepEqual(rows.slice(0, 31).map(row => row.id), [...ids].reverse());
    assert.equal(rows[0]?.action, 'organization.event'); assert.equal(rows[0]?.targetPersonId, null);
    assert.equal(rows[1]?.action, 'invitation.revoked'); assert.equal(rows[1]?.targetPersonId, f.owner);
    assert.equal(rows.at(-1)?.action, 'organization.created');
    assert.equal(JSON.stringify(rows).includes('private-provider-subject-canary'), false);
    assert.equal((await f.store.events(f.actor, other.id)).events.length, 1);
    assert.equal((await f.store.events(f.actor, f.organization.id, '1')).events.length, 0);
    assert.deepEqual(Object.keys(rows[0]!).sort(), ['action', 'actorPersonId', 'id', 'occurredAt', 'targetPersonId']);
  } finally { await f.close(); }
});

test('inspection cursor inputs are bounded and parameterized and every inspection remains read-only', live, async () => {
  const f = await fixture();
  try {
    await f.pool.query("INSERT INTO iam_subject_links(issuer,subject,person_id) VALUES('https://iam-private.example.test','never-expose-this-subject',$1)", [f.owner]);
    const snapshot = async () => (await f.pool.query(`SELECT
      (SELECT row_to_json(o) FROM organizations o WHERE id=$1) AS organization,
      (SELECT json_agg(m ORDER BY m.person_id) FROM organization_memberships m WHERE organization_id=$1) AS members,
      (SELECT json_agg(i ORDER BY i.id) FROM organization_invitations i WHERE organization_id=$1) AS invitations,
      (SELECT json_agg(e ORDER BY e.id) FROM organization_events e WHERE organization_id=$1) AS events,
      (SELECT count(*) FROM operator_audit_events) AS operator_events`, [f.organization.id])).rows[0];
    const before = await snapshot();
    for (const after of [null, [], ['value'], 1, 'not-a-uuid', "'; SELECT pg_sleep(1);--", 'x'.repeat(1024)]) {
      await assert.rejects(f.members(f.actor, f.organization.id, { after }), rejected(400, 'invalid_admin_cursor'));
      await assert.rejects(f.store.invitations(f.actor, f.organization.id, after), rejected(400, 'invalid_admin_cursor'));
    }
    for (const after of [null, [], 1, '0', '-1', '01', '1.0', '9223372036854775808', '9'.repeat(1000), '1;SELECT 1', randomUUID()]) {
      await assert.rejects(f.store.events(f.actor, f.organization.id, after), rejected(400, 'invalid_admin_cursor'));
    }
    const read = await Promise.all([f.store.detail(f.actor, f.organization.id), f.members(f.actor, f.organization.id, { after: '' }),
      f.store.invitations(f.actor, f.organization.id, ''), f.store.events(f.actor, f.organization.id, '')]);
    assert(!JSON.stringify(read).includes('never-expose-this-subject'));
    assert(!JSON.stringify(read).includes('iam-private.example.test'));
    assert.deepEqual(await snapshot(), before);
  } finally { await f.close(); }
});

test('organization roster filters combine recorded membership state, role and literal person ID prefix before native pagination', async () => {
  const f = await fixture();
  try {
    const other = await new OrganizationStore(f.pool).create(f.actor, 'Unrelated roster');
    for (let i = 0; i < 41; i++) {
      await f.pool.query('INSERT INTO persons(id,status) VALUES($1,$2)', [personId(i), i === 7 ? 'suspended' : 'active']);
      await f.pool.query(`INSERT INTO organization_memberships(organization_id,person_id,role,status,joined_at,ended_at)
        VALUES($1,$2,$3,$4,'2026-01-02T03:04:05Z',$5)`, [f.organization.id, personId(i), i === 0 ? 'owner' : i < 5 ? 'administrator' : 'member',
        i === 3 ? 'left' : i === 4 ? 'removed' : 'active', i === 3 || i === 4 ? '2026-02-03T04:05:06Z' : null]);
    }
    await f.pool.query(`INSERT INTO organization_memberships(organization_id,person_id,role,status) VALUES($1,$2,'member','active')`, [other.id, f.owner]);
    const query = { membershipStatus: 'active', role: 'member', personIdPrefix: '10000000-0000-4000-8000-0000000000' };
    const first = await f.members(f.actor, f.organization.id, query);
    const second = await f.members(f.actor, f.organization.id, { ...query, after: first.nextCursor });
    assert.equal(first.members.length, 25); assert.equal(first.nextCursor, personId(29));
    assert.equal(second.members.length, 11); assert.equal(second.nextCursor, null);
    assert.deepEqual([...first.members, ...second.members].map(row => row.personId), Array.from({ length: 36 }, (_, i) => personId(i + 5)));
    assert.equal(first.members.find(row => row.personId === personId(7))?.personStatus, 'suspended');
    const left = await f.members(f.actor, f.organization.id, { membershipStatus: 'left', role: 'administrator' });
    assert.deepEqual(left.members.map(row => row.personId), [personId(3)]); assert.equal(left.members[0]?.endedAt, '2026-02-03T04:05:06.000Z');
    assert.deepEqual((await f.members(f.actor, f.organization.id, { membershipStatus: 'removed' })).members.map(row => row.personId), [personId(4)]);
    assert.deepEqual((await f.members(f.actor, f.organization.id, { role: 'owner', personIdPrefix: personId(0).toUpperCase() })).members.map(row => row.personId), [personId(0)]);
    assert.deepEqual((await f.members(f.actor, other.id, query)).members, []);
    assert.deepEqual((await f.members(f.actor, f.organization.id, { ...query, after: personId(99) })).members, []);
    const unchangedCounts = await f.store.detail(f.actor, f.organization.id);
    assert.equal(unchangedCounts.organization.totalMembershipCount, 42); assert.equal(unchangedCounts.organization.activeMemberCount, 39);
    await f.pool.query("UPDATE organization_memberships SET role='administrator',status='removed',ended_at=now() WHERE organization_id=$1 AND person_id=$2", [f.organization.id, personId(5)]);
    const fresh = await f.members(f.actor, f.organization.id, query);
    assert.equal(fresh.members[0]?.personId, personId(6));
    assert.deepEqual((await f.members(f.actor, f.organization.id, { role: 'administrator', membershipStatus: 'removed' })).members.map(row => row.personId), [personId(4), personId(5)]);
  } finally { await f.close(); }
});

test('organization roster rejects unknown, repeated and nonliteral filters after read authority and stays read-only', async () => {
  const f = await fixture();
  try {
    const snapshot = async () => (await f.pool.query(`SELECT
      (SELECT json_agg(m ORDER BY m.person_id) FROM organization_memberships m WHERE organization_id=$1) AS members,
      (SELECT count(*) FROM organization_events) AS events,(SELECT count(*) FROM operator_audit_events) AS audits`, [f.organization.id])).rows[0];
    const before = await snapshot();
    for (const query of [null, [], { unknown: '' }, { status: 'active' }, { membershipStatus: ['active', 'removed'] },
      { role: ['owner'] }, { personIdPrefix: [f.owner] }, { membershipStatus: 'suspended' }, { role: 'realm_admin' },
      { personIdPrefix: '100' }, { personIdPrefix: '1000%' }, { personIdPrefix: '1000_' }, { personIdPrefix: '1000\\' },
      { personIdPrefix: 'private@example.test' }, { personIdPrefix: "'; SELECT pg_sleep(1);--" }, { personIdPrefix: '0000-' },
      { personIdPrefix: '0'.repeat(37) }, { personIdPrefix: '1000\n' }, Object.create({ role: 'owner' })]) {
      await assert.rejects(f.members(f.actor, f.organization.id, query), rejected(400, 'invalid_admin_query'));
      await assert.rejects(f.members(f.owner, f.organization.id, query), rejected(403, 'operator_access_denied'));
    }
    for (const after of [null, [], [f.owner], 'not-a-uuid']) {
      await assert.rejects(f.members(f.actor, f.organization.id, { after }), rejected(400, 'invalid_admin_cursor'));
    }
    await assert.rejects(f.members(f.actor, f.organization.id, 'after'), rejected(400, 'invalid_admin_cursor'));
    assert.deepEqual((await f.members(f.actor, f.organization.id, f.owner)).members, []);
    assert.deepEqual((await f.members(f.actor, f.organization.id, { membershipStatus: '', role: '', personIdPrefix: '', after: '' })).members.map(row => row.personId), [f.owner]);
    await f.members(f.actor, f.organization.id, { role: 'owner', personIdPrefix: '0000' });
    assert.deepEqual(await snapshot(), before);
    await manageOperatorRole(f.pool, f.actor, 'revoke', 'support_reader', 'roster-filter-revoked');
    await assert.rejects(f.members(f.actor, f.organization.id, { role: 'owner' }), rejected(403, 'operator_access_denied'));
  } finally { await f.close(); }
});

test('filtered organization roster rechecks current authority after a queued role revocation', async () => {
  const f = await fixture();
  try {
    let entered!: () => void, resume!: () => void;
    const enteredPromise = new Promise<void>(resolve => { entered = resolve; });
    const resumePromise = new Promise<void>(resolve => { resume = resolve; });
    class PausedOperators extends OperatorStore {
      override async require(id: string, permission: OperatorPermission) {
        const roles = await super.require(id, permission);
        entered(); await resumePromise; return roles;
      }
    }
    const store = new OrganizationInspectionStore(f.pool, new PausedOperators(f.pool));
    const reading = store.members(f.actor, f.organization.id, { role: 'owner' }, f.auth);
    await enteredPromise;
    await manageOperatorRole(f.pool, f.actor, 'revoke', 'support_reader', 'roster-filter-race-revoked');
    resume();
    await assert.rejects(reading, rejected(403, 'operator_access_denied'));
  } finally { await f.close(); }
});

test('organization roster requires current first-party authentication and rejects revoked, expired and mismapped bearers', async () => {
  const f = await fixture();
  try {
    await assert.rejects(f.store.members(f.actor, f.organization.id, { role: 'owner' }), rejected(401, 'session_ended'));
    for (const replacement of [{ client: 'registered-peer' }, { sid: '' }, { expiresAt: undefined },
      { expiresAt: Math.floor(Date.now() / 1000) }, { issuer: 'https://foreign-issuer.invalid' }, { subject: 'foreign-subject' }]) {
      await assert.rejects(f.members(f.actor, f.organization.id, { role: 'owner' }, { ...f.auth, ...replacement }), rejected(401, 'session_ended'));
    }
    await f.pool.query("INSERT INTO revoked_oidc_sessions(issuer,sid,expires_at) VALUES($1,$2,now()+interval '1 hour')", [f.auth.issuer, f.auth.sid]);
    await assert.rejects(f.members(f.actor, f.organization.id, { role: 'owner' }), rejected(401, 'session_ended'));
    await f.pool.query('DELETE FROM revoked_oidc_sessions WHERE issuer=$1 AND sid=$2', [f.auth.issuer, f.auth.sid]);
    await f.pool.query('UPDATE persons SET session_not_before=$2 WHERE id=$1', [f.actor, f.auth.issuedAt! + 1]);
    await assert.rejects(f.members(f.actor, f.organization.id, { role: 'owner' }), rejected(401, 'session_ended'));
    await assert.rejects(f.members(f.actor, f.organization.id, { role: 'owner' }, { ...f.auth, issuedAt: undefined }), rejected(401, 'session_ended'));
    assert.equal((await f.members(f.actor, f.organization.id, { role: 'owner' }, { ...f.auth, issuedAt: f.auth.issuedAt! + 1 })).members.length, 1);
  } finally { await f.close(); }
});

test('native filtered roster queued at its actor lock rejects a bearer whose cutoff advances before the read', async () => {
  const f = await fixture();
  const blocker = await f.pool.connect();
  let committed = false;
  try {
    await blocker.query('BEGIN');
    const blockerPid = (await blocker.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid;
    await blocker.query('SELECT id FROM persons WHERE id=$1 FOR UPDATE', [f.actor]);
    const queued = f.members(f.actor, f.organization.id, { role: 'owner' }).then(() => null, error => error as unknown);
    let waiting = false;
    for (let attempt = 0; attempt < 200; attempt++) {
      waiting = (await f.pool.query<{ waiting: boolean }>('SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE $1::int=ANY(pg_blocking_pids(pid))) AS waiting', [blockerPid])).rows[0]!.waiting;
      if (waiting) break;
      await delay(10);
    }
    assert.equal(waiting, true, 'The native filtered roster must actually wait on the actor row');
    await blocker.query('UPDATE persons SET session_not_before=$2 WHERE id=$1', [f.actor, f.auth.issuedAt! + 1]);
    await blocker.query('COMMIT'); committed = true;
    assert(rejected(401, 'session_ended')(await queued));
  } finally {
    if (!committed) await blocker.query('ROLLBACK');
    blocker.release();
    await f.close();
  }
});

test('filtered roster SELECT waits reject a bearer that expires or whose recorded browser session ends before completion', async () => {
  const f = await fixture();
  try {
    for (const ending of ['expiry', 'revoked-session'] as const) {
      const auth = ending === 'expiry' ? { ...f.auth, expiresAt: Math.floor(Date.now() / 1000) + 2 } : f.auth;
      const blocker = await f.pool.connect();
      let committed = false;
      try {
        await blocker.query('BEGIN');
        const blockerPid = (await blocker.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid;
        await blocker.query('LOCK TABLE organization_memberships IN ACCESS EXCLUSIVE MODE');
        const queued = f.members(f.actor, f.organization.id, { role: 'owner' }, auth).then(() => null, error => error as unknown);
        let waiting = false;
        for (let attempt = 0; attempt < 200; attempt++) {
          waiting = (await f.pool.query<{ waiting: boolean }>('SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE $1::int=ANY(pg_blocking_pids(pid))) AS waiting', [blockerPid])).rows[0]!.waiting;
          if (waiting) break;
          await delay(10);
        }
        assert.equal(waiting, true, 'The filtered roster SELECT must actually wait on its source table');
        if (ending === 'expiry') await delay(Math.max(0, auth.expiresAt! * 1000 - Date.now()) + 20);
        else await f.pool.query("INSERT INTO revoked_oidc_sessions(issuer,sid,expires_at) VALUES($1,$2,now()+interval '1 hour')", [auth.issuer, auth.sid]);
        await blocker.query('COMMIT'); committed = true;
        assert(rejected(401, 'session_ended')(await queued));
      } finally {
        if (!committed) await blocker.query('ROLLBACK');
        blocker.release();
        await f.pool.query('DELETE FROM revoked_oidc_sessions WHERE issuer=$1 AND sid=$2', [f.auth.issuer, f.auth.sid]);
      }
    }
  } finally { await f.close(); }
});
