import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { companyAccessFixture } from './company-access-fixture.js';
import { openIsolatedDatabase } from './isolated-database.js';
import type { AuthenticatedSubject } from '../src/auth.js';
import { EmailInvitationStore, emailInvitationLimits } from '../src/email-invitations.js';
import { PostgresIdentityStore } from '../src/identity.js';
import { MemberChangesStore, parseMemberChangeQuery, type MemberChange } from '../src/member-changes.js';
import { OrganizationStore, type OrganizationRole } from '../src/organizations.js';

const code = (status: number, value: string) => (error: any) => error?.status === status && error?.code === value;

async function fixture() {
  const db = await openIsolatedDatabase();
  const identities = new PostgresIdentityStore(db.pool), organizations = new OrganizationStore(db.pool);
  const signIn = async (email = `${randomUUID()}@example.test`) => {
    const auth: AuthenticatedSubject = { issuer: 'https://iam.members.example.test/realms/private', subject: randomUUID(), client: 'accesslobby-web', sid: randomUUID(),
      issuedAt: Math.floor(Date.now() / 1000) - 1, expiresAt: Math.floor(Date.now() / 1000) + 300, verifiedEmail: email };
    return { id: (await identities.resolve(auth)).id, auth };
  };
  const owner = await signIn('owner@example.test');
  const org = await organizations.create(owner.id, 'Example', owner.auth);
  const join = async (role: OrganizationRole) => {
    const person = await signIn();
    await db.pool.query("INSERT INTO organization_memberships(organization_id,person_id,role,status) VALUES($1,$2,$3,'active')", [org.id, person.id, role]);
    return person;
  };
  const roles = async () => Object.fromEntries((await db.pool.query("SELECT person_id,role FROM organization_memberships WHERE organization_id=$1 AND status='active'", [org.id])).rows.map(row => [row.person_id, row.role]));
  return { ...db, signIn, owner, org, join, roles, organizations, changes: new MemberChangesStore(organizations), email: new EmailInvitationStore(organizations) };
}

test('the preview names what each person loses and writes nothing', async () => {
  const f = await fixture(); try {
    const admin = await f.join('administrator'), member = await f.join('member');
    await f.email.create(admin.id, f.org.id, { email: 'a@example.test', role: 'member' }, admin.auth);
    await f.organizations.invite(admin.id, f.org.id, (await f.signIn()).id, 'member', admin.auth);
    await f.pool.query(`INSERT INTO applications(id,client_id,name,redirect_uri,logout_uri,owner_person_id,owner_organization_id,origin_challenge,visibility,admission)
      VALUES($1,'members-app','Stock app','https://stock.example.test/cb','https://stock.example.test/',$2,$3,$4,'hidden','grant_required')`, [randomUUID(), f.owner.id, f.org.id, 'p'.repeat(43)]);
    const events = async () => (await f.pool.query('SELECT count(*)::int AS n FROM organization_events')).rows[0].n, before = await events();
    const preview = await f.changes.preview(f.owner.id, f.org.id, 'remove', [admin.id, member.id], f.owner.auth);
    assert.deepEqual(preview.people.map(item => [item.role, item.blocked, item.invitationsWithdrawn, item.stopsManagingApps, item.companyAccess]),
      [['administrator', null, 2, true, []], ['member', null, 0, false, []]]);
    assert.deepEqual(preview.organizationApps, { total: 1, names: ['Stock app'] });
    // The preview matches what then happens.
    assert.equal(await events(), before);
    const done = await f.changes.apply(f.owner.id, f.org.id, { change: 'remove', people: [{ personId: admin.id, expectedRole: 'administrator' }, { personId: member.id, expectedRole: 'member' }] }, f.owner.auth);
    assert.deepEqual(done.results.map(item => item.status), ['changed', 'changed']);
    assert.deepEqual(await f.roles(), { [f.owner.id]: 'owner' });
    const left = await f.pool.query(`SELECT count(*)::int AS n FROM (SELECT status FROM organization_invitations UNION ALL SELECT status FROM organization_email_invitations) i WHERE status='pending'`);
    assert.equal(left.rows[0].n, 0);
  } finally { await f.close(); }
});

test('each refusal is named before anything changes, and one refusal stops the whole list', async () => {
  const f = await fixture(); try {
    const second = await f.join('owner'), admin = await f.join('administrator'), member = await f.join('member'), stranger = await f.signIn();
    const blocked = async (who: typeof f.owner, change: MemberChange, ids: string[]) => (await f.changes.preview(who.id, f.org.id, change, ids, who.auth)).people.map(item => item.blocked);
    assert.deepEqual(await blocked(f.owner, 'remove', [f.owner.id, second.id, stranger.id]), ['yourself', null, 'not_a_member']);
    assert.deepEqual(await blocked(f.owner, 'administrator', [admin.id, member.id]), ['no_change', null]);
    assert.deepEqual(await blocked(admin, 'remove', [second.id, member.id]), ['permission', null]);
    assert.deepEqual(await blocked(admin, 'administrator', [member.id]), ['permission']);
    // Only leaving is open to a member, and the last owner cannot leave.
    assert.deepEqual(await blocked(member, 'remove', [member.id]), [null]);
    for (const [change, ids] of [['remove', [admin.id]], ['owner', [member.id]]] as const) await assert.rejects(f.changes.preview(member.id, f.org.id, change, [...ids], member.auth), code(403, 'membership_permission_denied'));
    await assert.rejects(f.changes.preview(stranger.id, f.org.id, 'remove', [member.id], stranger.auth), code(404, 'organization_not_found'));
    await f.pool.query("UPDATE persons SET status='suspended' WHERE id=$1", [second.id]);
    assert.deepEqual(await blocked(f.owner, 'remove', [f.owner.id]), ['last_owner'], 'a suspended owner does not count');

    const all = await f.roles();
    const apply = (people: { personId: string; expectedRole: string }[], change = 'administrator') => f.changes.apply(f.owner.id, f.org.id, { change, people }, f.owner.auth);
    await assert.rejects(apply([{ personId: member.id, expectedRole: 'member' }, { personId: stranger.id, expectedRole: 'member' }]), code(409, 'member_change_blocked'));
    await assert.rejects(apply([{ personId: member.id, expectedRole: 'owner' }]), code(409, 'stale_member_role'));
    await assert.rejects(apply([{ personId: f.owner.id, expectedRole: 'owner' }], 'remove'), code(409, 'last_owner'));
    assert.deepEqual(await f.roles(), all);
    for (const input of [null, {}, { change: 'remove', people: [] }, { change: 'ban', people: [{ personId: member.id, expectedRole: 'member' }] }, { change: 'remove', people: [{ personId: member.id }] },
      { change: 'remove', people: Array(2).fill({ personId: member.id, expectedRole: 'member' }) }]) {
      await assert.rejects(f.changes.apply(f.owner.id, f.org.id, input, f.owner.auth), code(400, 'invalid_member_change'));
    }
    assert.throws(() => parseMemberChangeQuery({ change: 'remove', person: Array.from({ length: 26 }, () => randomUUID()) }), code(400, 'invalid_member_change'));
  } finally { await f.close(); }
});

test('two owners cannot remove each other and leave nobody in charge', async () => {
  const f = await fixture(); try {
    const second = await f.join('owner');
    const attempts = await Promise.allSettled([
      f.changes.apply(f.owner.id, f.org.id, { change: 'remove', people: [{ personId: second.id, expectedRole: 'owner' }] }, f.owner.auth),
      f.changes.apply(second.id, f.org.id, { change: 'remove', people: [{ personId: f.owner.id, expectedRole: 'owner' }] }, second.auth)]);
    assert.equal(attempts.filter(item => item.status === 'fulfilled').length, 1);
    assert.equal(Object.values(await f.roles()).filter(role => role === 'owner').length, 1);
  } finally { await f.close(); }
});

test('many addresses are invited in one step, within the same limits and without revealing accounts', async () => {
  const f = await fixture(); try {
    const existing = await f.signIn('has.account@example.test');
    await f.email.create(f.owner.id, f.org.id, { email: 'waiting@example.test', role: 'member' }, f.owner.auth);
    const many = (emails: unknown, role = 'member') => f.email.createMany(f.owner.id, f.org.id, { emails, role }, f.owner.auth);
    const result = await many(['new@example.test', 'NEW@example.test ', 'has.account@example.test', 'waiting@example.test', 'owner@example.test']);
    assert.deepEqual([result.created, result.alreadyWaiting, result.leftOutYourself], [2, 1, true]);
    assert(!JSON.stringify(result).includes(existing.id));
    const count = async () => (await f.pool.query('SELECT count(*)::int AS n FROM organization_email_invitations')).rows[0].n;
    assert.equal(await count(), 3);
    for (const emails of [[], 'a@example.test', ['a@example.test', 'not an address'], Array.from({ length: 51 }, (_, i) => `p${i}@example.test`)]) {
      await assert.rejects(many(emails), code(400, 'invalid_email_invitation_list'));
    }
    // One over the daily limit creates none of them.
    const room = emailInvitationLimits.createdPerInviterPerDay - 3, list = Array.from({ length: room + 1 }, (_, i) => `p${i}@example.test`);
    await assert.rejects(many(list), code(429, 'daily_invitation_limit'));
    assert.equal(await count(), 3);
    assert.equal((await many(list.slice(1))).created, room);
    const admin = await f.join('administrator');
    await assert.rejects(f.email.createMany(admin.id, f.org.id, { emails: ['z@example.test'], role: 'administrator' }, admin.auth), code(403, 'membership_permission_denied'));
  } finally { await f.close(); }
});

test('removing a person names the units and app permissions of this organization that end, and only those', async () => {
  const f = await companyAccessFixture(); try {
    const changes = new MemberChangesStore(f.organizations), unit = randomUUID();
    // A second owner of company A, with a current sign-in.
    const auth: AuthenticatedSubject = { issuer: 'https://iam.members.example.test/realms/private', subject: randomUUID(), client: 'accesslobby-web', sid: randomUUID(),
      issuedAt: Math.floor(Date.now() / 1000) - 1, expiresAt: Math.floor(Date.now() / 1000) + 300 };
    const owner = (await new PostgresIdentityStore(f.pool).resolve(auth)).id;
    await f.pool.query("INSERT INTO organization_memberships(organization_id,person_id,role,status) VALUES($1,$2,'owner','active')", [f.companyA.id, owner]);
    await f.pool.query("INSERT INTO organization_units(id,organization_id,kind,name,created_by) VALUES($1,$2,'branch','Kumasi branch',$3)", [unit, f.companyA.id, f.aOwner]);
    await f.pool.query('INSERT INTO organization_unit_members(id,unit_id,organization_id,person_id,added_by) VALUES($1,$2,$3,$4,$5)', [randomUUID(), unit, f.companyA.id, f.james, f.aOwner]);
    for (const [installation, manager, capability] of [[f.a, f.aOwner, 'sales.read'], [f.b, f.bOwner, 'finance']] as const) {
      await f.assignments.addReason(manager, installation.id, { termId: await f.termOf(installation.id, manager), capability,
        expectedAuthorityRevision: await f.revisionOf(installation.id, manager), expiresAt: new Date(Date.now() + 86_400_000).toISOString(), source: { kind: 'direct' } });
    }
    const [person] = (await changes.preview(owner, f.companyA.id, 'remove', [f.james], auth)).people;
    assert.deepEqual([person?.unitsLeft, person?.companyAccess], [['Kumasi branch'], [{ application: 'Studio', permission: 'sales.read' }]]);
    // A role change ends neither.
    const [kept] = (await changes.preview(owner, f.companyA.id, 'administrator', [f.james], auth)).people;
    assert.deepEqual([kept?.blocked, kept?.unitsLeft, kept?.companyAccess], [null, [], []]);
    await changes.apply(owner, f.companyA.id, { change: 'remove', people: [{ personId: f.james, expectedRole: 'member' }] }, auth);
    const open = async (table: string) => (await f.pool.query(`SELECT organization_id FROM ${table} WHERE ended_at IS NULL`)).rows.map(row => row.organization_id);
    assert.deepEqual([await open('organization_unit_members'), await open('organization_assignments')], [[], [f.companyB.id]]);
  } finally { await f.close(); }
});
