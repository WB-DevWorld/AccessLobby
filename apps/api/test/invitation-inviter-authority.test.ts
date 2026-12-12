import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { openIsolatedDatabase } from './isolated-database.js';
import { InvitationLinksStore, inviterMayIssue } from '../src/invitation-links.js';
import { OrganizationError, OrganizationStore } from '../src/organizations.js';

const live = { skip: !process.env.TEST_DATABASE_URL };
const denied = (status: number, code: string) => (error: unknown) =>
  error instanceof OrganizationError && error.status === status && error.code === code;

async function fixture() {
  const db = await openIsolatedDatabase();
  const [owner, coOwner, admin, invitee, second] = Array.from({ length: 5 }, () => randomUUID()) as [string, string, string, string, string];
  await db.pool.query("INSERT INTO persons(id,status) SELECT unnest($1::uuid[]),'active'", [[owner, coOwner, admin, invitee, second]]);
  const actor = (subject: string) => ({ issuer: 'https://iam.inviter.example.test/realms/private', subject, client: 'accesslobby-web',
    sid: randomUUID(), issuedAt: Math.floor(Date.now() / 1000) - 1, expiresAt: Math.floor(Date.now() / 1000) + 300 });
  const actors = { invitee: actor(randomUUID()), second: actor(randomUUID()) };
  await db.pool.query('INSERT INTO iam_subject_links(issuer,subject,person_id) VALUES($1,$2,$3),($1,$4,$5)',
    [actors.invitee.issuer, actors.invitee.subject, invitee, actors.second.subject, second]);
  const store = new OrganizationStore(db.pool), links = new InvitationLinksStore(db.pool);
  const org = await store.create(owner, 'Inviter authority fixture');
  await db.pool.query(`INSERT INTO organization_memberships(organization_id,person_id,role,status)
    VALUES($1,$2,'owner','active'),($1,$3,'administrator','active')`, [org.id, coOwner, admin]);
  const invitation = async (id: string) => (await db.pool.query<{ status: string }>('SELECT status FROM organization_invitations WHERE id=$1', [id])).rows[0]!.status;
  const member = async (person: string) => (await db.pool.query<{ role: string }>(`SELECT role FROM organization_memberships
    WHERE organization_id=$1 AND person_id=$2 AND status='active'`, [org.id, person])).rows[0]?.role ?? null;
  return { ...db, owner, coOwner, admin, invitee, second, actors, store, links, org, invitation, member };
}

test('the inviter rule matches invitation creation authority', () => {
  assert.equal(inviterMayIssue('administrator', { status: 'active', role: 'owner' }), true);
  assert.equal(inviterMayIssue('member', { status: 'active', role: 'owner' }), true);
  assert.equal(inviterMayIssue('member', { status: 'active', role: 'administrator' }), true);
  assert.equal(inviterMayIssue('administrator', { status: 'active', role: 'administrator' }), false);
  for (const inviter of [{ status: 'active', role: 'member' }, { status: 'active', role: null }, { status: 'suspended', role: 'owner' }, undefined]) {
    assert.equal(inviterMayIssue('member', inviter), false);
  }
});

test('removing or demoting an inviter revokes only the pending invitations they can no longer issue', live, async () => {
  const f = await fixture();
  try {
    const fromAdmin = await f.store.invite(f.admin, f.org.id, f.invitee, 'member');
    const adminRole = await f.store.invite(f.coOwner, f.org.id, f.second, 'administrator');
    // Demoting a co-owner to administrator ends only their administrator invitations.
    await f.store.changeRole(f.owner, f.org.id, f.coOwner, 'administrator');
    assert.equal(await f.invitation(adminRole.id), 'revoked');
    assert.equal(await f.invitation(fromAdmin.id), 'pending');
    await assert.rejects(f.links.respond(f.second, f.actors.second, adminRole.id, { decision: 'accept' }), denied(404, 'invitation_not_found'));
    const memberRole = await f.store.invite(f.coOwner, f.org.id, f.second, 'member');
    // Removal of the administrator ends every pending invitation they issued.
    await f.store.leaveOrRemove(f.owner, f.org.id, f.admin);
    assert.equal(await f.invitation(fromAdmin.id), 'revoked');
    assert.equal((await f.links.get(f.invitee, f.actors.invitee, fromAdmin.id)).invitation.status, 'revoked');
    await assert.rejects(f.links.respond(f.invitee, f.actors.invitee, fromAdmin.id, { decision: 'accept' }), denied(404, 'invitation_not_found'));
    assert.equal(await f.member(f.invitee), null);
    // A member invitation issued by the co-owner after demotion to administrator remains usable.
    assert.deepEqual(await f.links.respond(f.second, f.actors.second, memberRole.id, { decision: 'accept' }), { organizationId: f.org.id, accepted: true });
    assert.equal(await f.member(f.second), 'member');
    // Demotion to member ends member invitations too; a revoked invitation can be replaced by a current manager.
    const another = await f.store.invite(f.coOwner, f.org.id, f.invitee, 'member');
    await f.store.changeRole(f.owner, f.org.id, f.coOwner, 'member');
    assert.equal(await f.invitation(another.id), 'revoked');
    const replaced = await f.store.invite(f.owner, f.org.id, f.invitee, 'member');
    assert.deepEqual(await f.links.respond(f.invitee, f.actors.invitee, replaced.id, { decision: 'accept' }), { organizationId: f.org.id, accepted: true });
    const events = (await f.pool.query<{ action: string; actor_person_id: string; target_person_id: string }>(`SELECT action,actor_person_id,target_person_id
      FROM organization_events WHERE organization_id=$1 AND action='invitation.revoked' ORDER BY id`, [f.org.id])).rows;
    assert.deepEqual(events, [
      { action: 'invitation.revoked', actor_person_id: f.owner, target_person_id: f.second },
      { action: 'invitation.revoked', actor_person_id: f.owner, target_person_id: f.invitee },
      { action: 'invitation.revoked', actor_person_id: f.owner, target_person_id: f.invitee },
    ]);
  } finally { await f.close(); }
});

test('acceptance rechecks inviter authority for stored invitations without revocation, including inviter suspension', live, async () => {
  const f = await fixture();
  try {
    const invite = await f.store.invite(f.admin, f.org.id, f.invitee, 'member');
    // Models an invitation stored before revocation existed, or any other path that ends the membership directly.
    await f.pool.query("UPDATE organization_memberships SET status='removed',ended_at=now() WHERE organization_id=$1 AND person_id=$2", [f.org.id, f.admin]);
    const view = await f.links.get(f.invitee, f.actors.invitee, invite.id);
    assert.equal(view.invitation.status, 'unavailable'); assert.equal(view.canRespond, false);
    assert.equal((view.invitation as { unavailableReason?: string }).unavailableReason, 'inviter_authority');
    assert.deepEqual((await f.store.list(f.invitee)).invitations, [], 'An unusable invitation is not offered in the account list');
    await assert.rejects(f.links.respond(f.invitee, f.actors.invitee, invite.id, { decision: 'accept' }), denied(404, 'invitation_not_found'));
    assert.equal(await f.invitation(invite.id), 'pending'); assert.equal(await f.member(f.invitee), null);
    // Declining an unusable invitation stays possible and records the decision.
    assert.deepEqual(await f.links.respond(f.invitee, f.actors.invitee, invite.id, { decision: 'decline' }), { organizationId: f.org.id, accepted: false });

    const fromCoOwner = await f.store.invite(f.coOwner, f.org.id, f.second, 'administrator');
    await f.pool.query("UPDATE persons SET status='suspended' WHERE id=$1", [f.coOwner]);
    assert.equal((await f.links.get(f.second, f.actors.second, fromCoOwner.id)).invitation.status, 'unavailable');
    await assert.rejects(f.links.respond(f.second, f.actors.second, fromCoOwner.id, { decision: 'accept' }), denied(404, 'invitation_not_found'));
    assert.equal(await f.member(f.second), null);
    // Authority is evaluated at use: once the inviter is active again, the same unexpired invitation works.
    await f.pool.query("UPDATE persons SET status='active' WHERE id=$1", [f.coOwner]);
    assert.equal((await f.store.list(f.second)).invitations.length, 1);
    assert.deepEqual(await f.links.respond(f.second, f.actors.second, fromCoOwner.id, { decision: 'accept' }), { organizationId: f.org.id, accepted: true });
    assert.equal(await f.member(f.second), 'administrator');
  } finally { await f.close(); }
});

test('an administrator invitation accepted after the inviter is demoted in a concurrent transaction is refused', live, async () => {
  const f = await fixture(), blocker = await f.pool.connect();
  let pending: Promise<unknown> | undefined;
  try {
    const invite = await f.store.invite(f.coOwner, f.org.id, f.invitee, 'administrator');
    await blocker.query('BEGIN');
    const pid = (await blocker.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
    // Demote directly, without the revocation write, so only the acceptance-time check can refuse.
    await blocker.query('SELECT id FROM organizations WHERE id=$1 FOR UPDATE', [f.org.id]);
    await blocker.query("UPDATE organization_memberships SET role='administrator' WHERE organization_id=$1 AND person_id=$2", [f.org.id, f.coOwner]);
    pending = f.links.respond(f.invitee, f.actors.invitee, invite.id, { decision: 'accept' }).then(value => value, (error: unknown) => error);
    for (let i = 0; ; i++) {
      if ((await f.pool.query('SELECT 1 FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))', [pid])).rowCount) break;
      if (i > 200) throw new Error('Acceptance did not wait on the organization lock');
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    await blocker.query('COMMIT');
    assert(denied(404, 'invitation_not_found')(await pending));
    assert.equal(await f.invitation(invite.id), 'pending'); assert.equal(await f.member(f.invitee), null);
  } finally { await blocker.query('ROLLBACK').catch(() => {}); blocker.release(); await pending; await f.close(); }
});

test('an expired invitation keeps its expired state even when its inviter no longer has authority', live, async () => {
  const f = await fixture();
  try {
    const invite = await f.store.invite(f.admin, f.org.id, f.invitee, 'member');
    await f.pool.query("UPDATE organization_invitations SET expires_at=clock_timestamp()-interval '1 minute' WHERE id=$1", [invite.id]);
    await f.pool.query("UPDATE organization_memberships SET status='removed',ended_at=now() WHERE organization_id=$1 AND person_id=$2", [f.org.id, f.admin]);
    const view = await f.links.get(f.invitee, f.actors.invitee, invite.id);
    assert.equal(view.invitation.status, 'expired'); assert.equal(view.canRespond, false);
    assert.equal(Object.hasOwn(view.invitation, 'unavailableReason'), false);
    // An inactive organization reports its own reason.
    await f.pool.query("UPDATE organizations SET status='suspended' WHERE id=$1", [f.org.id]);
    const inactive = await f.links.get(f.invitee, f.actors.invitee, invite.id);
    assert.equal(inactive.invitation.status, 'unavailable');
    assert.equal((inactive.invitation as { unavailableReason?: string }).unavailableReason, 'organization');
  } finally { await f.close(); }
});
