import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { Pool } from 'pg';
import { openIsolatedDatabase } from './isolated-database.js';
import { OrganizationError, OrganizationStore } from '../src/organizations.js';
import { OrganizationWorkspaceStore } from '../src/organization-workspace.js';
import { InvitationLinksStore } from '../src/invitation-links.js';
import type { AuthenticatedSubject } from '../src/auth.js';

const uuid = (prefix: string, i: number) => `${prefix}-0000-4000-8000-${String(i).padStart(12, '0')}`;
const denied = (status: number, code: string) => (error: unknown) => error instanceof OrganizationError && error.status === status && error.code === code;
async function fixture() {
  const f = await openIsolatedDatabase(), owner = 'ffffffff-ffff-4fff-8fff-ffffffffffff', admin = uuid('20000000', 1), outside = uuid('30000000', 1);
  const members = Array.from({ length: 31 }, (_, i) => uuid('10000000', i + 1)), people = { owner, admin, member: members[0]!, outside };
  await f.pool.query("INSERT INTO persons(id,status) SELECT unnest($1::uuid[]),'active'", [[owner, admin, outside, ...members]]);
  const actors: Record<string, AuthenticatedSubject> = {};
  async function actor(name: string, personId: string) {
    const value = { issuer: 'https://iam.organization-workspace.example.test/realms/fixture', subject: randomUUID(), sid: randomUUID(),
      client: 'accesslobby-web', issuedAt: Math.floor(Date.now() / 1000) - 1, expiresAt: Math.floor(Date.now() / 1000) + 300 };
    await f.pool.query('INSERT INTO iam_subject_links(issuer,subject,person_id) VALUES($1,$2,$3)', [value.issuer, value.subject, personId]);
    actors[name] = value; return value;
  }
  for (const [name, personId] of Object.entries(people)) await actor(name, personId);
  const store = new OrganizationStore(f.pool), workspace = new OrganizationWorkspaceStore(store), organization = await store.create(owner, 'Workspace fixture');
  await f.pool.query("INSERT INTO organization_memberships(organization_id,person_id,role,status) SELECT $1::uuid,unnest($2::uuid[]),'member','active'", [organization.id, members]);
  await f.pool.query("INSERT INTO organization_memberships(organization_id,person_id,role,status) VALUES($1,$2,'administrator','active')", [organization.id, admin]);
  return { ...f, people, actors, actor, store, workspace, organization, members };
}

test('organization workspace pages a real roster with viewer authority independent of its rows and preserves the legacy response', async () => {
  const f = await fixture(); try {
    const first = await f.workspace.members(f.people.owner, f.organization.id, {}, f.actors.owner);
    assert.equal(first.viewerRole, 'owner'); assert.equal(first.members.length, 25);
    assert(first.members.every(row => row.role === 'member')); assert(!first.members.some(row => row.personId === f.people.owner));
    assert.equal(first.nextCursor, f.members[24]);
    const second = await f.workspace.members(f.people.owner, f.organization.id, { after: first.nextCursor! }, f.actors.owner);
    assert.equal(second.members.length, 8); assert.equal(second.nextCursor, null);
    assert.equal(new Set([...first.members, ...second.members].map(row => row.personId)).size, 33);
    assert.equal((await f.workspace.overview(f.people.owner, f.organization.id, f.actors.owner)).viewerRole, 'owner');
    const filtered = await f.workspace.members(f.people.member, f.organization.id, { role: 'administrator', personIdPrefix: '2000' }, f.actors.member);
    assert.equal(filtered.viewerRole, 'member'); assert.deepEqual(filtered.members, [{ personId: f.people.admin, role: 'administrator', name: null }]);
    assert.equal((await f.store.detail(f.people.owner, f.organization.id)).members.length, 33);
    await assert.rejects(f.workspace.overview(f.people.outside, f.organization.id, f.actors.outside), denied(404, 'organization_not_found'));
    await assert.rejects(f.workspace.invitations(f.people.member, f.organization.id, {}, f.actors.member), denied(403, 'membership_permission_denied'));
    await assert.rejects(f.workspace.members(f.people.owner, f.organization.id, {}, { ...f.actors.owner!, client: 'a-peer' }), denied(403, 'first_party_only'));
    await assert.rejects(f.workspace.overview(f.people.owner, f.organization.id), denied(401, 'session_ended'));
    await assert.rejects(f.workspace.members(f.people.owner, f.organization.id, { after: ['invalid'] }, f.actors.owner), denied(400, 'invalid_organization_query'));
    await f.store.leaveOrRemove(f.people.owner, f.organization.id, f.people.member, f.actors.owner);
    await assert.rejects(f.workspace.members(f.people.member, f.organization.id, {}, f.actors.member), denied(404, 'organization_not_found'));
    await assert.rejects(f.store.leaveOrRemove(f.people.owner, f.organization.id, f.people.owner, f.actors.owner), denied(409, 'last_owner'));
  } finally { await f.close(); }
});

async function seedInvitations(f: Awaited<ReturnType<typeof fixture>>) {
  const targets = Array.from({ length: 35 }, (_, i) => uuid('60000000', i));
  await f.pool.query("INSERT INTO persons(id,status) SELECT unnest($1::uuid[]),'active'", [targets]);
  for (let i = 0; i < targets.length; i++) {
    const state = ['expired', 'pending', 'declined', 'revoked', 'accepted'][i % 5]!, status = state === 'expired' ? 'pending' : state;
    await f.pool.query(`INSERT INTO organization_invitations(id,organization_id,invited_person_id,invited_by,role,status,expires_at,created_at,decided_at)
      VALUES($1,$2,$3,$4,$5,$6,clock_timestamp()+$7::interval,clock_timestamp()-interval '8 days',
        CASE WHEN $6='pending' THEN NULL ELSE clock_timestamp()-interval '2 days' END)`,
    [uuid('40000000', i), f.organization.id, targets[i], f.people.owner, i === 5 || i === 6 ? 'administrator' : 'member', status,
      state === 'expired' ? '-1 day' : '1 day']);
  }
  await f.pool.query("INSERT INTO organization_memberships(organization_id,person_id,role,status) VALUES($1,$2,'member','active')", [f.organization.id, targets[2]]);
  await f.pool.query(`INSERT INTO organization_invitations(id,organization_id,invited_person_id,invited_by,role,status,expires_at)
    VALUES($1,$2,$3,$4,'member','pending',clock_timestamp()+interval '1 day')`, [uuid('70000000', 1), f.organization.id, targets[3], f.people.owner]);
  return targets;
}

test('invitation outbox exposes bounded lifecycle facts and derives manager actions without creating invitations or app authority', async () => {
  const f = await fixture(); try {
    const targets = await seedInvitations(f), count = async () => (await f.pool.query('SELECT count(*)::int AS count FROM organization_invitations')).rows[0].count;
    const before = await count(), first = await f.workspace.invitations(f.people.owner, f.organization.id, {}, f.actors.owner);
    assert.equal(first.invitations.length, 25); assert.equal(first.nextCursor, uuid('40000000', 24));
    const next = await f.workspace.invitations(f.people.owner, f.organization.id, { after: first.nextCursor! }, f.actors.owner);
    assert.equal(next.invitations.length, 11); assert.equal(next.nextCursor, null); assert.equal(await count(), before);
    for (const status of ['pending', 'expired', 'accepted', 'declined', 'revoked']) {
      const page = await f.workspace.invitations(f.people.owner, f.organization.id, { status }, f.actors.owner);
      assert(page.invitations.length > 0); assert(page.invitations.every(row => (row.pendingExpired ? 'expired' : row.status) === status));
    }
    const expired = (await f.workspace.invitations(f.people.owner, f.organization.id, { invitationId: uuid('40000000', 0) }, f.actors.owner)).invitations[0]!;
    assert.equal(expired.pendingExpired, true); assert.equal(expired.status, 'pending'); assert.equal(expired.canReplace, true); assert.equal(expired.canRevoke, false);
    const oldDeclined = (await f.workspace.invitations(f.people.owner, f.organization.id, { invitationId: uuid('40000000', 2) }, f.actors.owner)).invitations[0]!;
    assert.equal(oldDeclined.canReplace, false, 'An already-active member is not offered replacement');
    const oldRevoked = (await f.workspace.invitations(f.people.owner, f.organization.id, { invitationId: uuid('40000000', 3) }, f.actors.owner)).invitations[0]!;
    assert.equal(oldRevoked.canReplace, false, 'A newer current invitation prevents duplicate replacement');
    const adminRows = await f.workspace.invitations(f.people.admin, f.organization.id, { role: 'administrator' }, f.actors.admin);
    assert.equal(adminRows.viewerRole, 'administrator'); assert(adminRows.invitations.length > 0);
    assert(adminRows.invitations.every(row => !row.canReplace && !row.canRevoke));
    assert.equal((await f.workspace.invitations(f.people.owner, f.organization.id, { personIdPrefix: targets[0] }, f.actors.owner)).invitations.length, 1);
    assert.equal((expired as any).personStatus, undefined); assert.equal((expired as any).providerSubject, undefined);
  } finally { await f.close(); }
});

test('existing mutation creates a distinct seven-day replacement and never revives the expired invitation', async () => {
  const f = await fixture(); try {
    const targets = await seedInvitations(f), target = targets[0]!, oldId = uuid('40000000', 0), actor = await f.actor('recipient', target);
    const links = new InvitationLinksStore(f.pool), before = Date.now();
    const created = await f.store.invite(f.people.owner, f.organization.id, target, 'member', f.actors.owner);
    assert.notEqual(created.id, oldId);
    const row = (await f.pool.query('SELECT expires_at FROM organization_invitations WHERE id=$1', [created.id])).rows[0];
    assert(row.expires_at.getTime() >= before + 7 * 86400000 && row.expires_at.getTime() <= Date.now() + 7 * 86400000);
    assert.equal((await links.get(target, actor, oldId)).invitation.status, 'revoked');
    await assert.rejects(links.respond(target, actor, oldId, { decision: 'accept' }), denied(404, 'invitation_not_found'));
    assert.equal((await f.workspace.invitations(f.people.owner, f.organization.id, { invitationId: oldId }, f.actors.owner)).invitations[0]!.canReplace, false);
    await assert.rejects(f.store.invite(f.people.owner, f.organization.id, target, 'member', f.actors.owner), denied(409, 'invitation_pending'));
    assert.equal((await f.pool.query("SELECT count(*)::int AS count FROM organization_memberships WHERE organization_id=$1 AND person_id=$2", [f.organization.id, target])).rows[0].count, 0);
    await links.respond(target, actor, created.id, { decision: 'accept' });
    assert.equal((await f.workspace.overview(target, f.organization.id, actor)).viewerRole, 'member');
  } finally { await f.close(); }
});

test('every new organization view refuses a SID revoked after its actual selection before data returns', async () => {
  const f = await fixture(); try {
    for (const kind of ['overview', 'members', 'invitations'] as const) {
      let selected = 0;
      const pool = { connect: async () => {
        const db = await f.pool.connect(), originalQuery = db.query, execute = db.query.bind(db) as (...args: any[]) => Promise<any>, release = db.release;
        (db as any).query = async (...args: any[]) => {
          const result = await execute(...args), text = typeof args[0] === 'string' ? args[0] : '';
          const dataRead = kind === 'overview' ? /^SELECT id,name\b[^;]* FROM organizations/.test(text) :
            kind === 'members' ? text.startsWith('SELECT m.person_id,m.role') : text.startsWith('SELECT i.id,i.invited_person_id');
          if (dataRead && !selected++) await f.pool.query(`INSERT INTO revoked_oidc_sessions(issuer,sid,expires_at)
            VALUES($1,$2,clock_timestamp()+interval '1 hour')`, [f.actors.owner!.issuer, f.actors.owner!.sid]);
          return result;
        };
        db.release = (...args) => { db.query = originalQuery; db.release = release; return release.apply(db, args); };
        return db;
      } } as Pool;
      const workspace = new OrganizationWorkspaceStore(new OrganizationStore(pool));
      const work = kind === 'overview' ? workspace.overview(f.people.owner, f.organization.id, f.actors.owner) :
        workspace[kind](f.people.owner, f.organization.id, {}, f.actors.owner);
      await assert.rejects(work, denied(401, 'session_ended')); assert.equal(selected, 1, kind);
      await f.pool.query('DELETE FROM revoked_oidc_sessions WHERE issuer=$1 AND sid=$2', [f.actors.owner!.issuer, f.actors.owner!.sid]);
    }
  } finally { await f.close(); }
});
