import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { ApplicationStore } from '../src/applications.js';
import { ExternalParticipantStore } from '../src/external-participants.js';
import { PostgresIdentityStore } from '../src/identity.js';
import { MemberChangesStore } from '../src/member-changes.js';
import { OrganizationLeavingStore } from '../src/organization-managers.js';
import { OrganizationNoticeStore } from '../src/organization-notices.js';
import { OrganizationStore, type OrganizationRole } from '../src/organizations.js';
import { openIsolatedDatabase, testRuntimeRole } from './isolated-database.js';

const now = () => Math.floor(Date.now() / 1000), day = 86_400_000;
const refusal = (status: number, code: string) => (error: any) => { assert.deepEqual([error.status, error.code], [status, code]); return true; };

async function fixture() {
  const f = await openIsolatedDatabase(), identities = new PostgresIdentityStore(f.pool), organizations = new OrganizationStore(f.pool);
  const sign = async () => {
    const auth = { issuer: 'https://managers.fixture.invalid/realms/owned', subject: randomUUID(), client: 'accesslobby-web', sid: randomUUID(), issuedAt: now(), authTime: now(), expiresAt: now() + 900 };
    return { id: (await identities.resolve(auth)).id, auth };
  };
  const owner = await sign(), company = (await organizations.create(owner.id, 'Ama Foods', owner.auth)).id;
  const join = async (role: OrganizationRole) => { const person = await sign();
    await f.pool.query("INSERT INTO organization_memberships(organization_id,person_id,role,status) VALUES($1,$2,$3,'active')", [company, person.id, role]); return person; };
  const due = async () => { const at = (await f.pool.query<{ at: Date | null }>('SELECT managers_due_at AS at FROM organizations WHERE id=$1', [company])).rows[0]!.at;
    return at && Math.round((at.getTime() - Date.now()) / day); };
  const notices = async (who = owner) => (await new OrganizationNoticeStore(f.pool).notices(who.id, company, who.auth)).managers;
  return { ...f, organizations, owner, company, join, due, notices };
}

test('OWN-004: the rule starts at three people, gives 30 days when growing and 14 after losing somebody', async () => {
  const f = await fixture(); try {
    assert.deepEqual(await f.notices(), { missing: 0, dueAt: null, appsPaused: false, oneOwner: true });
    const first = await f.join('member');
    assert.equal(await f.due(), null);
    const second = await f.join('member');
    assert.equal(await f.due(), 30);
    assert.equal((await f.notices())!.missing, 2);
    assert.equal(await f.notices(first), null, 'a member is not asked to arrange it');
    await f.organizations.changeRole(f.owner.id, f.company, first.id, 'administrator', f.owner.auth);
    assert.equal(await f.due(), 30, 'one is still missing');
    // A second owner counts as one of the people who can manage the company.
    await f.organizations.changeRole(f.owner.id, f.company, second.id, 'owner', f.owner.auth);
    assert.equal(await f.due(), null);
    assert.equal((await f.notices())!.oneOwner, false);
    const third = await f.join('administrator'); await f.join('member');
    await f.organizations.leaveOrRemove(f.owner.id, f.company, third.id, f.owner.auth);
    assert.equal(await f.due(), null);
    // Removing somebody always works, and starts 14 days.
    await f.organizations.leaveOrRemove(f.owner.id, f.company, first.id, f.owner.auth);
    assert.equal(await f.due(), 14, 'two owners and one member are left');
    // The date does not move while the company is short of people.
    await f.join('member');
    assert.equal(await f.due(), 14);
  } finally { await f.close(); }
});

test('OWN-004: whoever is needed names somebody else first; an administrator can announce it and go after 14 days', async () => {
  const f = await fixture(); try {
    const { organizations, owner, company } = f, admin = await f.join('administrator'), other = await f.join('administrator'), member = await f.join('member');
    const changes = new MemberChangesStore(organizations), leaving = new OrganizationLeavingStore(organizations);
    assert.equal(await f.due(), null);
    const preview = async () => changes.preview(admin.id, company, 'remove', [admin.id], admin.auth);
    assert.equal((await preview()).people[0]!.blocked, 'managers_required');
    await assert.rejects(changes.apply(admin.id, company, { change: 'remove', people: [{ personId: admin.id, expectedRole: 'administrator' }] }, admin.auth), refusal(409, 'managers_required'));
    await assert.rejects(organizations.leaveOrRemove(admin.id, company, admin.id, admin.auth), refusal(409, 'managers_required'));
    // Members come and go freely, and an owner names somebody instead of announcing.
    await assert.rejects(leaving.announce(owner.id, company, { announce: true }, owner.auth), refusal(409, 'owner_names_replacement'));
    await assert.rejects(leaving.announce(member.id, company, { announce: true }, member.auth), refusal(403, 'membership_permission_denied'));
    await assert.rejects(leaving.announce(admin.id, company, {}, admin.auth), refusal(400, 'invalid_leaving'));
    assert.equal((await leaving.announce(admin.id, company, { announce: true }, admin.auth)).changed, true);
    assert.equal((await leaving.announce(admin.id, company, { announce: true }, admin.auth)).changed, false);
    assert.equal(Math.round((Date.parse((await preview()).leavesFrom!) - Date.now()) / day), 14);
    const seen = await new OrganizationNoticeStore(f.pool).notices(owner.id, company, owner.auth);
    assert.deepEqual(seen.leavingSoon.map(item => item.personId), [admin.id]);
    await assert.rejects(organizations.leaveOrRemove(admin.id, company, admin.id, admin.auth), refusal(409, 'managers_required'));
    await f.pool.query("UPDATE organization_memberships SET leaving_announced_at=leaving_announced_at-interval '15 days',joined_at=joined_at-interval '20 days' WHERE person_id=$1", [admin.id]);
    assert.equal((await preview()).people[0]!.blocked, null);
    await organizations.leaveOrRemove(admin.id, company, admin.id, admin.auth);
    assert.equal(await f.due(), 14);
    // An owner, too, names somebody before giving up their part; afterwards it works.
    await organizations.changeRole(owner.id, company, other.id, 'owner', owner.auth);
    await assert.rejects(organizations.changeRole(owner.id, company, owner.id, 'member', owner.auth), refusal(409, 'managers_required'));
    await organizations.changeRole(owner.id, company, owner.id, 'administrator', owner.auth);
  } finally { await f.close(); }
});

test('OWN-004: after the date the company gets no new apps, and works on otherwise', async () => {
  const f = await fixture(); try {
    const apps = new ApplicationStore(f.pool, ['accesslobby-web']), first = await f.join('member'), second = await f.join('member');
    const register = (clientId: string) => apps.request(f.owner.id, { clientId, name: 'An app', redirectUri: `https://${clientId}.example.test/callback`, logoutUri: `https://${clientId}.example.test/`,
      visibility: 'hidden', admission: 'grant_required', organizationId: f.company }, f.owner.auth);
    await register('in-time');
    await f.pool.query("UPDATE organizations SET managers_due_at=now()-interval '1 minute'");
    assert.equal((await f.notices())!.appsPaused, true);
    await assert.rejects(register('too-late'), refusal(409, 'managers_required'));
    assert.equal((await apps.mine(f.owner.id, f.owner.auth)).length, 1);
    for (const person of [first, second]) await f.organizations.changeRole(f.owner.id, f.company, person.id, 'administrator', f.owner.auth);
    await register('named-them');
  } finally { await f.close(); }
});

test('OWN-004: guests do not count, and a second install changes no date', async () => {
  const f = await fixture(); try {
    await f.join('member'); const guest = await f.join('member');
    assert.equal(await f.due(), 30);
    const participants = new ExternalParticipantStore(f.pool), endsAt = new Date(Date.now() + 9 * day).toISOString();
    await participants.setParticipation(f.owner.id, f.company, guest.id, { kind: 'guest', sponsorPersonId: f.owner.id, endsAt }, f.owner.auth);
    assert.equal(await f.due(), null);
    await participants.setParticipation(f.owner.id, f.company, guest.id, { kind: 'member' }, f.owner.auth);
    assert.equal(await f.due(), 30);
    if (testRuntimeRole) return; // Only the schema owner installs.
    const install = () => f.pool.query(readFileSync(new URL('../migrations/098_company_rescue.sql', import.meta.url), 'utf8'));
    await f.pool.query("UPDATE organizations SET managers_due_at=now()+interval '3 days'");
    await install();
    assert.equal(await f.due(), 3);
    // As on the first install, when no company has a date yet.
    await f.pool.query('UPDATE organizations SET managers_due_at=NULL');
    await install();
    assert.equal(await f.due(), 30);
  } finally { await f.close(); }
});

test('OWN-004: nobody is held in a suspended company, where nobody can be named', async () => {
  const f = await fixture(); try {
    const admin = await f.join('administrator'); await f.join('administrator'); await f.join('member');
    await assert.rejects(f.organizations.leaveOrRemove(admin.id, f.company, admin.id, admin.auth), refusal(409, 'managers_required'));
    await f.pool.query("UPDATE organizations SET status='suspended' WHERE id=$1", [f.company]);
    assert.equal((await f.organizations.leaveOrRemove(admin.id, f.company, admin.id, admin.auth)).status, 'left');
  } finally { await f.close(); }
});
