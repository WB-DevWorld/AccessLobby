import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { EmailInvitationStore } from '../src/email-invitations.js';
import { PostgresIdentityStore } from '../src/identity.js';
import { InvitationLinksStore } from '../src/invitation-links.js';
import { MemberChangesStore } from '../src/member-changes.js';
import { OrganizationNoticeStore } from '../src/organization-notices.js';
import { OwnerFreezeScheduler } from '../src/organization-owners.js';
import { recordStanding } from '../src/organization-suspension.js';
import { OrganizationStore, type OrganizationRole } from '../src/organizations.js';
import { openIsolatedDatabase, testRuntimeRole } from './isolated-database.js';

const now = () => Math.floor(Date.now() / 1000), day = 86_400_000;
const refusal = (status: number, code: string) => (error: any) => { assert.deepEqual([error.status, error.code], [status, code]); return true; };

async function fixture() {
  const f = await openIsolatedDatabase(), identities = new PostgresIdentityStore(f.pool), organizations = new OrganizationStore(f.pool);
  const sign = async () => {
    const auth = { issuer: 'https://owners.fixture.invalid/realms/owned', subject: randomUUID(), client: 'accesslobby-web', sid: randomUUID(), issuedAt: now(), authTime: now(), expiresAt: now() + 900 };
    return { id: (await identities.resolve(auth)).id, auth };
  };
  const owner = await sign(), company = (await organizations.create(owner.id, 'Ama Foods', owner.auth)).id;
  const join = async (role: OrganizationRole) => { const person = await sign();
    await f.pool.query("INSERT INTO organization_memberships(organization_id,person_id,role,status) VALUES($1,$2,$3,'active')", [company, person.id, role]); return person; };
  const days = (at: Date | string | null | undefined) => at ? Math.round((new Date(at).getTime() - Date.now()) / day) : null;
  /** The column, as the database keeps it. */
  const stored = async () => days((await f.pool.query<{ at: Date | null }>('SELECT owners_due_at AS at FROM organizations WHERE id=$1', [company])).rows[0]!.at);
  /** What owners and administrators are told. */
  const told = async (who = owner) => { const seen = (await new OrganizationNoticeStore(f.pool).notices(who.id, company, who.auth)).secondOwner;
    return seen && { owners: seen.owners, days: days(seen.dueAt) }; };
  const listed = async (who = owner) => { const context = (await organizations.list(who.id, who.auth)).contexts[1] as { secondOwnerDueAt?: string }; return days(context.secondOwnerDueAt); };
  const age = (length: string) => f.pool.query('UPDATE organizations SET created_at=created_at-$1::interval', [length]);
  const status = async () => (await f.pool.query<{ status: string }>('SELECT status FROM organizations WHERE id=$1', [company])).rows[0]!.status;
  const expire = () => f.pool.query("UPDATE organizations SET owners_due_at=now()-interval '1 minute' WHERE id=$1", [company]);
  /** An operator's decision, as ORG-003 records it. */
  const standing = async (version: string, wanted: 'active' | 'suspended') => { const db = await f.pool.connect();
    try { await recordStanding(db, { organizationId: company, version, status: wanted, reason: wanted === 'suspended' ? 'other' : null, reference: 'TEST-1', changedBy: owner.id }); } finally { db.release(); } };
  return { ...f, organizations, owner, company, sign, join, stored, told, listed, age, status, expire, standing, freezer: new OwnerFreezeScheduler(f.pool) };
}

test('OWN-006: an organization starts with one owner and 90 days; only a second owner ends that', async () => {
  const f = await fixture(); try {
    assert.equal(await f.stored(), 90);
    assert.deepEqual(await f.told(), { owners: 1, days: 90 });
    assert.equal(await f.listed(), 90);
    const admin = await f.join('administrator'), member = await f.join('member');
    assert.equal(await f.stored(), 90, 'administrators and members are no owners');
    assert.deepEqual(await f.told(admin), { owners: 1, days: 90 });
    assert.equal(await f.told(member), null);
    assert.equal(await f.listed(admin), null, 'only an owner can act on it, so only an owner gets it in the list');
    await f.organizations.changeRole(f.owner.id, f.company, member.id, 'owner', f.owner.auth);
    assert.deepEqual([await f.stored(), await f.told(), await f.listed()], [null, null, null]);
  } finally { await f.close(); }
});

test('OWN-006: dropping back to one owner gives 30 days, or what is left of the first 90', async () => {
  const f = await fixture(); try {
    const second = await f.join('owner'), changes = new MemberChangesStore(f.organizations);
    assert.equal((await changes.preview(f.owner.id, f.company, 'administrator', [second.id], f.owner.auth)).oneOwnerLeft, true);
    await f.age('10 days');
    await f.organizations.changeRole(f.owner.id, f.company, second.id, 'administrator', f.owner.auth);
    assert.equal(await f.stored(), 80);
    await f.organizations.changeRole(f.owner.id, f.company, second.id, 'owner', f.owner.auth);
    await f.age('300 days');
    const leaving = await changes.preview(second.id, f.company, 'remove', [second.id], second.auth);
    assert.deepEqual([leaving.people[0]!.blocked, leaving.oneOwnerLeft], [null, true], 'nobody is held');
    await f.organizations.leaveOrRemove(second.id, f.company, second.id, second.auth);
    assert.equal(await f.stored(), 30);
    // Members who come and go move nothing, and are no reason for the warning.
    const member = await f.join('member');
    assert.equal('oneOwnerLeft' in await changes.preview(f.owner.id, f.company, 'remove', [member.id], f.owner.auth), false);
    assert.equal(await f.stored(), 30);
  } finally { await f.close(); }
});

test('OWN-006: an owner whose account is suspended does not count, and counts again afterwards', async () => {
  const f = await fixture(); try {
    const second = await f.join('owner'); await f.age('300 days');
    await f.pool.query("UPDATE persons SET status='suspended',updated_at=now() WHERE id=$1", [second.id]);
    assert.deepEqual(await f.told(), { owners: 1, days: 30 });
    await f.pool.query("UPDATE persons SET status='active' WHERE id=$1", [second.id]);
    assert.equal(await f.told(), null);
  } finally { await f.close(); }
});

test('OWN-006: after the date the organization is frozen; only a second owner can be found, and that lifts it', async () => {
  const f = await fixture(); try {
    const { organizations, owner, company } = f, admin = await f.join('administrator'), guest = await f.sign();
    assert.deepEqual(await f.freezer.runOnce(), { lifted: 0, frozen: 0 }, 'nothing happens before the date');
    await f.expire();
    assert.deepEqual(await f.freezer.runOnce(), { lifted: 0, frozen: 1 });
    assert.deepEqual(await f.freezer.runOnce(), { lifted: 0, frozen: 0 });
    assert.equal(await f.status(), 'suspended');
    // Nobody works for it: not a context, and no work in it.
    const seen = await organizations.list(owner.id, owner.auth);
    assert.equal(seen.contexts.length, 1);
    assert.equal(seen.suspendedOrganizations[0]!.frozen, true);
    const gone = refusal(404, 'organization_not_found');
    await assert.rejects(organizations.detail(owner.id, company, owner.auth), gone);
    await assert.rejects(organizations.changeRole(owner.id, company, admin.id, 'member', owner.auth), gone);
    await assert.rejects(organizations.leaveOrRemove(owner.id, company, admin.id, owner.auth), gone);
    await assert.rejects(organizations.updateProfile(owner.id, company, { organizationType: null, businessCategory: 'Food' }, owner.auth), gone);
    const emails = new EmailInvitationStore(organizations);
    await assert.rejects(emails.createMany(owner.id, company, { emails: ['a@ama.example'], role: 'member' }, owner.auth), gone);
    assert.deepEqual((await organizations.activeMemberships(owner.id, owner.auth, true)).map(row => row.organizationStatus), ['suspended']);
    // The way out: invite, join, become owner.
    const view = async (who: typeof owner) => (await organizations.standing(who.id, company, who.auth)).organization as { frozen?: { candidates: { personId: string }[] } };
    assert.deepEqual((await view(owner)).frozen!.candidates.map(item => item.personId), [admin.id]);
    assert.deepEqual((await view(admin)).frozen!.candidates, [], 'only an owner chooses');
    const byEmail = await emails.create(owner.id, company, { email: 'b@ama.example', role: 'member' }, owner.auth);
    assert.equal((await emails.list(owner.id, company, {}, owner.auth)).invitations.length, 1);
    await emails.revoke(owner.id, company, byEmail.id, owner.auth);
    const invitation = await organizations.invite(owner.id, company, guest.id, 'member', owner.auth);
    assert.equal((await organizations.list(guest.id, guest.auth)).invitations.length, 1);
    const links = new InvitationLinksStore(f.pool);
    assert.equal((await links.get(guest.id, guest.auth, invitation.id)).canRespond, true);
    await links.respond(guest.id, guest.auth, invitation.id, { decision: 'accept' });
    assert.equal(await f.status(), 'suspended', 'a member is no owner');
    await assert.rejects(organizations.changeRole(admin.id, company, guest.id, 'owner', admin.auth), refusal(403, 'membership_permission_denied'));
    await organizations.changeRole(owner.id, company, guest.id, 'owner', owner.auth);
    assert.equal(await f.status(), 'active');
    assert.deepEqual([await f.stored(), (await organizations.list(owner.id, owner.auth)).contexts.length], [null, 2]);
    assert.deepEqual(await f.freezer.runOnce(), { lifted: 0, frozen: 0 });
  } finally { await f.close(); }
});

test('OWN-006: a freeze and a suspension by an operator are two things, and each outlives the other', async () => {
  const f = await fixture(); try {
    const second = await f.join('administrator');
    await f.expire(); await f.freezer.runOnce();
    await f.standing('1', 'suspended');
    await assert.rejects(f.organizations.changeRole(f.owner.id, f.company, second.id, 'owner', f.owner.auth), refusal(404, 'organization_not_found'));
    assert.equal('frozen' in (await f.organizations.standing(f.owner.id, f.company, f.owner.auth)).organization, false, 'people read about the suspension first');
    await f.standing('2', 'active');
    assert.equal(await f.status(), 'suspended', 'still no second owner');
    await f.standing('3', 'suspended');
    await f.pool.query("UPDATE organization_memberships SET role='owner' WHERE person_id=$1", [second.id]);
    assert.equal(await f.status(), 'suspended', 'a second owner does not lift what an operator decided');
    await f.standing('4', 'active');
    assert.equal(await f.status(), 'active');
  } finally { await f.close(); }
});

test('OWN-006: a second owner whose account is suspended for 30 days freezes it, and their return lifts it', async () => {
  const f = await fixture(); try {
    const second = await f.join('owner'); await f.age('300 days');
    await f.pool.query("UPDATE persons SET status='suspended',updated_at=now()-interval '31 days' WHERE id=$1", [second.id]);
    assert.equal((await f.freezer.runOnce()).frozen, 1);
    await f.join('member');
    assert.equal(await f.status(), 'suspended', 'a new member changes nothing');
    await f.pool.query("UPDATE persons SET status='active' WHERE id=$1", [second.id]);
    assert.deepEqual(await f.freezer.runOnce(), { lifted: 1, frozen: 0 });
    assert.equal(await f.status(), 'active');
  } finally { await f.close(); }
});

test('OWN-006: a lifted suspension gives time again, and a later install moves no date', async () => {
  const f = await fixture(); try {
    await f.pool.query("UPDATE organizations SET owners_due_at=now()+interval '3 days'");
    await f.standing('1', 'suspended'); await f.standing('2', 'active');
    assert.equal(await f.stored(), 30);
    if (testRuntimeRole) return; // Only the schema owner installs.
    const install = () => f.pool.query(readFileSync(new URL('../migrations/103_second_owner.sql', import.meta.url), 'utf8'));
    await f.pool.query("UPDATE organizations SET owners_due_at=now()+interval '3 days'");
    await install();
    assert.equal(await f.stored(), 3);
    // As on the first install, for an organization that has existed for long.
    await f.age('300 days'); await f.pool.query('UPDATE organizations SET owners_due_at=NULL');
    await install();
    assert.equal(await f.stored(), 90);
  } finally { await f.close(); }
});
