import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { openIsolatedDatabase } from './isolated-database.js';
import { AccountExportStore } from '../src/account-export.js';
import type { AuthenticatedSubject } from '../src/auth.js';
import { PostgresIdentityStore } from '../src/identity.js';
import { InvitationLinksStore } from '../src/invitation-links.js';
import { OrganizationMemberNamesStore } from '../src/organization-member-names.js';
import { OrganizationUnitStore } from '../src/organization-units.js';
import { OrganizationWorkspaceStore } from '../src/organization-workspace.js';
import { OrganizationStore } from '../src/organizations.js';

const code = (status: number, value: string) => (error: any) => error?.status === status && error?.code === value;

async function setUp() {
  const f = await openIsolatedDatabase();
  const identities = new PostgresIdentityStore(f.pool), organizations = new OrganizationStore(f.pool);
  const signIn = async () => {
    const auth: AuthenticatedSubject = { issuer: 'https://iam.names.example.test/realms/private', subject: randomUUID(), client: 'accesslobby-web', sid: randomUUID(),
      issuedAt: Math.floor(Date.now() / 1000) - 1, expiresAt: Math.floor(Date.now() / 1000) + 300 };
    return { id: (await identities.resolve(auth)).id, auth };
  };
  return { ...f, organizations, signIn, names: new OrganizationMemberNamesStore(organizations),
    workspace: new OrganizationWorkspaceStore(organizations), links: new InvitationLinksStore(f.pool) };
}

test('a name is shared only by its owner, seen only by members, and goes when the membership ends', async () => {
  const f = await setUp(); try {
    const owner = await f.signIn(), member = await f.signIn(), quiet = await f.signIn(), stranger = await f.signIn();
    const org = await f.organizations.create(owner.id, 'Example', owner.auth, undefined, 'Ama Mensah');
    const other = await f.organizations.create(member.id, 'Other', member.auth);
    const join = async (who: typeof owner, body: object) => {
      const invitation = await f.organizations.invite(owner.id, org.id, who.id, 'member', owner.auth);
      // The inviter learns no name from inviting.
      assert.deepEqual((await f.names.names(owner.id, org.id, { ids: who.id }, owner.auth)).names, []);
      return f.links.respond(who.id, who.auth, invitation.id, body);
    };
    const waiting = await f.organizations.invite(owner.id, org.id, stranger.id, 'member', owner.auth);
    await assert.rejects(f.links.respond(stranger.id, stranger.auth, waiting.id, { decision: 'decline', name: 'Kofi' }), code(400, 'invalid_invitation_response'));
    await assert.rejects(f.links.respond(stranger.id, stranger.auth, waiting.id, { decision: 'accept', name: 'see shop.example' }), code(400, 'invalid_member_name'));
    await f.links.respond(stranger.id, stranger.auth, waiting.id, { decision: 'decline' });
    await join(member, { decision: 'accept', name: ' Kofi Boateng ' });
    await join(quiet, { decision: 'accept' });

    const seen = await f.workspace.members(quiet.id, org.id, {}, quiet.auth);
    assert.deepEqual(new Map(seen.members.map(item => [item.personId, item.name])),
      new Map([[owner.id, 'Ama Mensah'], [member.id, 'Kofi Boateng'], [quiet.id, null]].sort((a, b) => a[0]! < b[0]! ? -1 : 1) as [string, string | null][]));
    assert.deepEqual((await f.workspace.members(owner.id, org.id, { name: 'BOAT' }, owner.auth)).members.map(item => item.personId), [member.id]);
    assert.deepEqual((await f.workspace.members(owner.id, org.id, { name: '%' }, owner.auth)).members, []);
    assert.equal((await f.workspace.overview(member.id, org.id, member.auth)).ownName, 'Kofi Boateng');
    // The name belongs to one organization.
    assert.equal((await f.workspace.overview(member.id, other.id, member.auth)).ownName, null);

    const ids = [owner.id, member.id, quiet.id, stranger.id].join(',');
    assert.deepEqual((await f.names.names(member.id, org.id, { ids }, member.auth)).names.map(item => item.name).sort(), ['Ama Mensah', 'Kofi Boateng']);
    await assert.rejects(f.names.names(stranger.id, org.id, { ids }, stranger.auth), code(404, 'organization_not_found'));
    assert.deepEqual((await f.names.names(quiet.id, org.id, {}, quiet.auth)).names.map(item => item.name), ['Ama Mensah', 'Kofi Boateng']);
    for (const query of [{ ids: '' }, { ids: 'x' }, { ids, more: '1' }, { ids: Array(101).fill(owner.id).join(',') }]) {
      await assert.rejects(f.names.names(owner.id, org.id, query, owner.auth), code(400, 'invalid_member_name_query'));
    }

    assert.equal((await f.names.setOwn(quiet.id, org.id, { name: 'Esi' }, quiet.auth)).name, 'Esi');
    assert.equal((await f.names.setOwn(quiet.id, org.id, { name: 'Esi Addo' }, quiet.auth)).name, 'Esi Addo');
    assert.equal((await f.names.setOwn(quiet.id, org.id, { name: null }, quiet.auth)).name, null);
    for (const body of [null, {}, { name: 'a' }, { name: 'call 0244 123 456' }, { name: 'Esi', personId: owner.id }]) {
      await assert.rejects(f.names.setOwn(quiet.id, org.id, body, quiet.auth), code(400, 'invalid_member_name'), JSON.stringify(body));
    }
    await assert.rejects(f.names.setOwn(stranger.id, org.id, { name: 'Yaw' }, stranger.auth), code(404, 'organization_not_found'));

    const exported = await new AccountExportStore(f.pool).export(member.id, member.auth);
    assert.deepEqual(exported.namesShownToOrganizations.map(item => [item.organizationId, item.name]), [[org.id, 'Kofi Boateng']]);
    await f.organizations.leaveOrRemove(owner.id, org.id, member.id, owner.auth);
    assert.equal((await f.pool.query('SELECT 1 FROM organization_member_names WHERE person_id=$1', [member.id])).rowCount, 0);
  } finally { await f.close(); }
});

test('an owner can limit the member list; members then see only managers, leads and themselves', async () => {
  const f = await setUp(); try {
    const owner = await f.signIn(), admin = await f.signIn(), one = await f.signIn(), two = await f.signIn();
    const org = await f.organizations.create(owner.id, 'Example', owner.auth);
    for (const [who, role] of [[admin, 'administrator'], [one, 'member'], [two, 'member']] as const) {
      await f.pool.query("INSERT INTO organization_memberships(organization_id,person_id,role,status) VALUES($1,$2,$3,'active')", [org.id, who.id, role]);
    }
    const count = async (who: typeof owner) => (await f.workspace.members(who.id, org.id, {}, who.auth)).members.length;
    assert.equal(await count(one), 4);
    for (const who of [admin, one]) await assert.rejects(f.names.setVisibility(who.id, org.id, { visibleTo: 'managers' }, who.auth), code(403, 'membership_permission_denied'));
    await assert.rejects(f.names.setVisibility(owner.id, org.id, { visibleTo: 'nobody' }, owner.auth), code(400, 'invalid_member_list_visibility'));
    assert.equal((await f.names.setVisibility(owner.id, org.id, { visibleTo: 'managers' }, owner.auth)).changed, true);
    assert.equal((await f.names.setVisibility(owner.id, org.id, { visibleTo: 'managers' }, owner.auth)).changed, false);
    assert.deepEqual([await count(owner), await count(admin), await count(one)], [4, 4, 3]);
    assert.deepEqual((await f.workspace.members(one.id, org.id, { personIdPrefix: two.id }, one.auth)).members, []);
    const detail = await f.organizations.detail(one.id, org.id, one.auth);
    assert(!detail.members.some(item => item.personId === two.id)); assert.equal(detail.members.length, 3);
    assert.equal((await f.workspace.overview(one.id, org.id, one.auth)).memberListVisibleTo, 'managers');

    await f.names.setOwn(two.id, org.id, { name: 'Yaw' }, two.auth);
    assert.deepEqual([(await f.names.names(one.id, org.id, {}, one.auth)).names.length, (await f.names.names(admin.id, org.id, {}, admin.auth)).names.length], [0, 1]);
    const units = new OrganizationUnitStore(f.organizations);
    const unit = await units.create(owner.id, org.id, { kind: 'team', name: 'Shop', parentId: null }, owner.auth);
    await units.changeMembers(owner.id, org.id, unit.id, { change: 'add', personIds: [one.id, two.id] }, owner.auth);
    assert.deepEqual((await units.people(one.id, org.id, unit.id, {}, one.auth)).people.map(item => item.personId), [one.id]);
    assert.equal((await units.people(admin.id, org.id, unit.id, {}, admin.auth)).people.length, 2);
    const named = (await units.people(admin.id, org.id, unit.id, { name: 'no such name%' }, admin.auth)).people;
    assert.equal(named.length, 0);
    assert.deepEqual((await units.people(admin.id, org.id, unit.id, { name: 'YA' }, admin.auth)).people.map(item => item.personId), [two.id]);
  } finally { await f.close(); }
});
