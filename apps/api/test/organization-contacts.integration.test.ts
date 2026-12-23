import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { openIsolatedDatabase } from './isolated-database.js';
import { AccountExportStore } from '../src/account-export.js';
import type { AuthenticatedSubject } from '../src/auth.js';
import { PostgresIdentityStore } from '../src/identity.js';
import { OperatorStore } from '../src/operators.js';
import { manageOperatorRole } from '../src/manage-operator.js';
import { OrganizationContactsStore } from '../src/organization-contacts.js';
import { OrganizationInspectionStore } from '../src/organization-inspection.js';
import { OrganizationWorkspaceStore } from '../src/organization-workspace.js';
import { OrganizationStore } from '../src/organizations.js';

const code = (status: number, value: string) => (error: any) => error?.status === status && error?.code === value;

test('owners and administrators keep three contacts; members never see them and an older view cannot overwrite', async () => {
  const f = await openIsolatedDatabase(); try {
    const identities = new PostgresIdentityStore(f.pool), organizations = new OrganizationStore(f.pool);
    const signIn = async (email: string) => {
      const auth: AuthenticatedSubject = { issuer: 'https://iam.contacts.example.test/realms/private', subject: randomUUID(), client: 'accesslobby-web', sid: randomUUID(),
        issuedAt: Math.floor(Date.now() / 1000) - 1, expiresAt: Math.floor(Date.now() / 1000) + 300, verifiedEmail: email };
      return { id: (await identities.resolve(auth)).id, auth };
    };
    const owner = await signIn('owner@example.test'), admin = await signIn('admin@example.test'), member = await signIn('member@example.test'), stranger = await signIn('x@example.test');
    const org = await organizations.create(owner.id, 'Example', owner.auth);
    for (const [who, role] of [[admin, 'administrator'], [member, 'member']] as const) {
      await f.pool.query("INSERT INTO organization_memberships(organization_id,person_id,role,status) VALUES($1,$2,$3,'active')", [org.id, who.id, role]);
    }
    const store = new OrganizationContactsStore(organizations), workspace = new OrganizationWorkspaceStore(organizations);
    const first = { name: 'Accounts team', email: 'billing@example.test' };
    const saved = await store.set(owner.id, org.id, 'billing', { contact: { ...first, email: ' Billing@Example.test ' }, expected: null }, owner.auth);
    assert.deepEqual([saved.contact, saved.changed], [first, true]);
    await store.set(admin.id, org.id, 'security', { contact: { name: null, email: 'admin@example.test' }, expected: null }, admin.auth);
    // An older view is refused; a repeat of the same answer is not.
    await assert.rejects(store.set(admin.id, org.id, 'billing', { contact: { name: null, email: 'new@example.test' }, expected: null }, admin.auth), code(409, 'stale_organization_contact'));
    assert.equal((await store.set(admin.id, org.id, 'billing', { contact: first, expected: null }, admin.auth)).changed, false);
    for (const body of [null, {}, { contact: first }, { contact: { email: 'x' }, expected: null }, { contact: { ...first, phone: '1' }, expected: null },
      { contact: { name: 'see shop.example', email: 'a@b.test' }, expected: null }]) {
      await assert.rejects(store.set(owner.id, org.id, 'technical', body, owner.auth), code(400, 'invalid_organization_contact'), JSON.stringify(body));
    }
    await assert.rejects(store.set(owner.id, org.id, 'legal', { contact: first, expected: null }, owner.auth), code(404, 'organization_contact_not_found'));
    await assert.rejects(store.set(member.id, org.id, 'billing', { contact: null, expected: first }, member.auth), code(403, 'membership_permission_denied'));
    await assert.rejects(store.set(stranger.id, org.id, 'billing', { contact: null, expected: first }, stranger.auth), code(404, 'organization_not_found'));

    const overview = await workspace.overview(admin.id, org.id, admin.auth);
    assert.deepEqual(overview.contacts?.map(item => [item.kind, item.email]), [['billing', 'billing@example.test'], ['security', 'admin@example.test']]);
    const seen = await workspace.overview(member.id, org.id, member.auth);
    assert.equal('contacts' in seen, false); assert(!JSON.stringify(seen).includes('billing@'));
    await manageOperatorRole(f.pool, stranger.id, 'grant', 'support_reader', 'contacts-reader-fixture');
    const inspected = await new OrganizationInspectionStore(f.pool, new OperatorStore(f.pool)).detail(stranger.id, org.id);
    assert.equal(inspected.organization.contacts.length, 2);
    const exported = await new AccountExportStore(f.pool).export(admin.id, admin.auth);
    assert.deepEqual(exported.organizationsListingYouAsContact.map(item => [item.organizationId, item.contactFor]), [[org.id, 'security']]);

    assert.equal((await store.set(owner.id, org.id, 'billing', { contact: null, expected: first }, owner.auth)).changed, true);
    assert.equal((await store.set(owner.id, org.id, 'billing', { contact: null, expected: first }, owner.auth)).changed, false);
    const events = (await f.pool.query("SELECT count(*)::int AS n FROM organization_events WHERE action='organization.contact_changed'")).rows[0].n;
    assert.equal(events, 3, 'one event for each real change, without the address');
  } finally { await f.close(); }
});
