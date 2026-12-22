import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openIsolatedDatabase } from './isolated-database.js';
import { OrganizationStore, OrganizationError } from '../src/organizations.js';
import { InvitationLinksStore } from '../src/invitation-links.js';
import type { Pool } from 'pg';

/** Invitation answers use the supported recipient-bound link route with a signed-in subject. */
async function invitationResponder(pool: Pool, people: string[]) {
  const links = new InvitationLinksStore(pool), actors = new Map<string, Parameters<InvitationLinksStore['respond']>[1]>();
  for (const person of people) {
    const actor = { issuer: 'https://iam.organizations.example.test/realms/private', subject: crypto.randomUUID(), client: 'accesslobby-web',
      sid: crypto.randomUUID(), issuedAt: Math.floor(Date.now() / 1000) - 1, expiresAt: Math.floor(Date.now() / 1000) + 300 };
    await pool.query('INSERT INTO iam_subject_links(issuer,subject,person_id) VALUES($1,$2,$3)', [actor.issuer, actor.subject, person]);
    actors.set(person, actor);
  }
  return (person: string, invitationId: string, accept: boolean) =>
    links.respond(person, actors.get(person)!, invitationId, { decision: accept ? 'accept' : 'decline' });
}

test('personal identity, membership invitation, role transfer and isolation', { skip: !process.env.TEST_DATABASE_URL }, async () => {
  const { pool, close } = await openIsolatedDatabase();
  const store = new OrganizationStore(pool);
  const owner = crypto.randomUUID();
  const member = crypto.randomUUID();
  const outsider = crypto.randomUUID();
  const forbidden = (code: string) => (error: unknown) => error instanceof OrganizationError && error.code === code;
  try {
    for (const id of [owner, member, outsider]) await pool.query("INSERT INTO persons(id, status) VALUES ($1, 'active')", [id]);
    const respond = await invitationResponder(pool, [member, outsider]);
    assert.deepEqual((await store.list(owner)).contexts, [{ type: 'personal' }]);
    const org = await store.create(owner, 'Example cooperative');
    const other = await store.create(outsider, 'Different organization');
    assert.equal(org.role, 'owner');
    assert.deepEqual(await store.activeMemberships(owner), [{ id: org.id, name: org.name, role: 'owner' }]);
    assert.deepEqual(await store.activeMemberships(member), []);
    assert.equal((await store.list(owner)).contexts.length, 2);
    assert.equal((await store.list(member)).contexts.length, 1);
    await assert.rejects(store.detail(outsider, org.id), forbidden('organization_not_found'));
    await assert.rejects(store.invite(outsider, org.id, member, 'member'), forbidden('organization_not_found'));
    await assert.rejects(store.leaveOrRemove(owner, org.id, owner), forbidden('last_owner'));
    await assert.rejects(store.invite(owner, org.id, crypto.randomUUID(), 'member'), forbidden('person_not_found'));
    const invite = await store.invite(owner, org.id, member, 'member');
    await assert.rejects(store.invite(owner, org.id, member, 'member'), forbidden('invitation_pending'));
    assert.equal((await store.list(member)).invitations[0]?.id, invite.id);
    await assert.rejects(respond(outsider, invite.id, true), forbidden('invitation_not_found'));
    await respond(member, invite.id, true);
    assert.deepEqual(await store.activeMemberships(member), [{ id: org.id, name: org.name, role: 'member' }]);
    await assert.rejects(respond(member, invite.id, true), forbidden('invitation_not_found'));
    assert.equal((await store.list(member)).contexts.length, 2);
    await assert.rejects(store.invite(member, org.id, outsider, 'member'), forbidden('membership_permission_denied'));
    await assert.rejects(store.changeRole(member, org.id, member, 'owner'), forbidden('membership_permission_denied'));
    await assert.rejects(store.detail(member, other.id), forbidden('organization_not_found'));
    // A change made from an older view is refused before anything is written.
    await assert.rejects(store.changeRole(owner, org.id, member, 'owner', undefined, 'administrator'),
      (error: unknown) => error instanceof OrganizationError && error.status === 409 && error.code === 'stale_member_role');
    await assert.rejects(store.changeRole(owner, org.id, member, 'owner', undefined, 'root'), forbidden('invalid_role'));
    assert.deepEqual(await store.activeMemberships(member), [{ id: org.id, name: org.name, role: 'member' }]);
    await store.changeRole(owner, org.id, member, 'owner', undefined, 'member');
    await pool.query("UPDATE persons SET status = 'suspended' WHERE id = $1", [member]);
    await assert.rejects(store.leaveOrRemove(owner, org.id, owner), forbidden('last_owner'));
    await pool.query("UPDATE persons SET status = 'active' WHERE id = $1", [member]);
    await store.leaveOrRemove(owner, org.id, owner);
    assert.deepEqual(await store.activeMemberships(owner), []);
    assert.equal((await store.list(owner)).contexts.length, 1);
    assert.equal((await store.detail(member, org.id)).members.length, 1);
    await assert.rejects(store.leaveOrRemove(member, org.id, member), forbidden('last_owner'));
    const audit = await pool.query<{ action: string }>('SELECT action FROM organization_events WHERE organization_id = $1 ORDER BY id', [org.id]);
    assert.deepEqual(audit.rows.map(row => row.action), [
      'organization.created', 'invitation.created', 'invitation.accepted', 'membership.role.owner', 'membership.left'
    ]);
  } finally { await close(); }
});

test('invitation lifecycle, administrator limits and rejoining after removal', { skip: !process.env.TEST_DATABASE_URL }, async () => {
  const { pool, close } = await openIsolatedDatabase();
  const store = new OrganizationStore(pool);
  const [owner, admin, member] = Array.from({ length: 3 }, () => crypto.randomUUID()) as [string, string, string];
  const forbidden = (code: string) => (error: unknown) => error instanceof OrganizationError && error.code === code;
  try {
    for (const id of [owner, admin, member]) await pool.query("INSERT INTO persons(id, status) VALUES ($1, 'active')", [id]);
    const respond = await invitationResponder(pool, [admin, member]);
    const org = await store.create(owner, 'Example team');
    const first = await store.invite(owner, org.id, admin, 'administrator');
    await respond(admin, first.id, false);
    const second = await store.invite(owner, org.id, admin, 'administrator');
    await respond(admin, second.id, true);
    await assert.rejects(store.invite(admin, org.id, member, 'administrator'), forbidden('membership_permission_denied'));
    const revoked = await store.invite(admin, org.id, member, 'member');
    await store.revoke(admin, org.id, revoked.id);
    await assert.rejects(respond(member, revoked.id, true), forbidden('invitation_not_found'));
    const expired = await store.invite(owner, org.id, member, 'member');
    await pool.query("UPDATE organization_invitations SET expires_at = now() - interval '1 second' WHERE id = $1", [expired.id]);
    await assert.rejects(respond(member, expired.id, true), forbidden('invitation_not_found'));
    const renewed = await store.invite(admin, org.id, member, 'member');
    await respond(member, renewed.id, true);
    await assert.rejects(store.leaveOrRemove(admin, org.id, owner), forbidden('membership_permission_denied'));
    await store.leaveOrRemove(admin, org.id, member);
    assert.equal((await store.list(member)).contexts.length, 1);
    const rejoin = await store.invite(owner, org.id, member, 'member');
    await respond(member, rejoin.id, true);
    assert.equal((await store.list(member)).contexts.length, 2);
    await pool.query("UPDATE organizations SET status = 'suspended' WHERE id = $1", [org.id]);
    assert.deepEqual(await store.activeMemberships(member), []);
    assert.deepEqual(await store.activeMemberships(owner), []);
  } finally { await close(); }
});
