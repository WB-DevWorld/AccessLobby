import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { openIsolatedDatabase } from './isolated-database.js';
import { ApplicationError, ApplicationStore } from '../src/applications.js';
import { ApplicationTransferStore } from '../src/application-transfers.js';
import { OrganizationStore } from '../src/organizations.js';

const live = { skip: !process.env.TEST_DATABASE_URL };
const appFails = (status: number, code: string) => (error: unknown) =>
  error instanceof ApplicationError && error.status === status && error.code === code;

async function fixture() {
  const db = await openIsolatedDatabase();
  const apps = new ApplicationStore(db.pool, ['accesslobby-web']);
  const transfers = new ApplicationTransferStore(db.pool);
  const organizations = new OrganizationStore(db.pool);
  const [developer, companyOwner, companyAdmin, companyMember, stranger] = Array.from({ length: 5 }, () => randomUUID()) as
    [string, string, string, string, string];
  await db.pool.query("INSERT INTO persons(id,status) SELECT unnest($1::uuid[]),'active'", [[developer, companyOwner, companyAdmin, companyMember, stranger]]);
  const org = await organizations.create(companyOwner, 'Receiving company');
  const other = await organizations.create(stranger, 'Unrelated company');
  await db.pool.query(`INSERT INTO organization_memberships(organization_id,person_id,role,status)
    VALUES($1,$2,'administrator','active'),($1,$3,'member','active'),($1,$4,'member','active')`, [org.id, companyAdmin, companyMember, developer]);
  const clientId = `transfer-${randomUUID().slice(0, 8)}`;
  const app = await apps.request(developer, { clientId, name: 'Agency app', redirectUri: `https://${clientId}.example.test/callback`,
    logoutUri: `https://${clientId}.example.test/`, visibility: 'discoverable', admission: 'grant_required' });
  await db.pool.query("UPDATE applications SET status='active',trust_class='first_party',activated_at=now(),origin_verified_at=now() WHERE id=$1", [app.id]);
  return { ...db, apps, transfers, organizations, developer, companyOwner, companyAdmin, companyMember, stranger, org, other, app };
}

test('a personal app moves to an organization only when its owner or administrator accepts (OWN-002)', live, async () => {
  const f = await fixture();
  try {
    const offered = await f.transfers.forApplication(f.developer, f.app.id);
    assert.deepEqual(offered.owner, { kind: 'person' });
    assert.deepEqual(offered.eligibleOrganizations, [{ id: f.org.id, name: 'Receiving company' }]);
    // Input and authority checks.
    await assert.rejects(f.transfers.request(f.developer, f.app.id, { organizationId: 'x' }), appFails(400, 'invalid_transfer_request'));
    await assert.rejects(f.transfers.request(f.developer, f.app.id, { organizationId: f.org.id, extra: 1 }), appFails(400, 'invalid_transfer_request'));
    await assert.rejects(f.transfers.request(f.stranger, f.app.id, { organizationId: f.other.id }), appFails(404, 'application_not_found'));
    // The developer is not in the other organization: it is not disclosed.
    await assert.rejects(f.transfers.request(f.developer, f.app.id, { organizationId: f.other.id }), appFails(404, 'organization_not_found'));
    await assert.rejects(f.transfers.request(f.developer, f.app.id, { organizationId: randomUUID() }), appFails(404, 'organization_not_found'));

    const requested = await f.transfers.request(f.developer, f.app.id, { organizationId: f.org.id });
    assert.equal(requested.transfer.status, 'pending');
    assert.equal(requested.transfer.organizationName, 'Receiving company');
    await assert.rejects(f.transfers.request(f.developer, f.app.id, { organizationId: f.org.id }), appFails(409, 'application_transfer_pending'));
    // Nothing changes until acceptance.
    assert.equal((await f.pool.query('SELECT owner_organization_id FROM applications WHERE id=$1', [f.app.id])).rows[0].owner_organization_id, null);
    assert.equal((await f.transfers.forApplication(f.developer, f.app.id)).transfer?.id, requested.transfer.id);

    // Managers of the organization see it; a plain member and outsiders do not.
    assert.deepEqual((await f.transfers.incoming(f.companyAdmin, f.org.id)).transfers.map(row => row.id), [requested.transfer.id]);
    await assert.rejects(f.transfers.incoming(f.companyMember, f.org.id), appFails(404, 'organization_not_found'));
    await assert.rejects(f.transfers.decide(f.companyMember, requested.transfer.id, { decision: 'accept' }), appFails(404, 'application_transfer_not_found'));
    await assert.rejects(f.transfers.decide(f.stranger, requested.transfer.id, { decision: 'accept' }), appFails(404, 'application_transfer_not_found'));
    await assert.rejects(f.transfers.decide(f.companyAdmin, requested.transfer.id, { decision: 'maybe' }), appFails(400, 'invalid_transfer_decision'));

    const before = (await f.pool.query('SELECT review_revision,administration_version FROM applications WHERE id=$1', [f.app.id])).rows[0];
    const accepted = await f.transfers.decide(f.companyAdmin, requested.transfer.id, { decision: 'accept' });
    assert.equal(accepted.status, 'accepted');
    const after = (await f.pool.query('SELECT owner_organization_id,owner_person_id,review_revision,administration_version FROM applications WHERE id=$1', [f.app.id])).rows[0];
    assert.equal(after.owner_organization_id, f.org.id);
    assert.equal(after.owner_person_id, f.developer, 'the registering person stays on record');
    assert.equal(Number(after.review_revision), Number(before.review_revision) + 1);
    assert(Number(after.administration_version) > Number(before.administration_version));
    await assert.rejects(f.transfers.decide(f.companyOwner, requested.transfer.id, { decision: 'decline' }), appFails(409, 'application_transfer_closed'));
    // The company now manages it; the developer, a plain member, no longer does.
    assert.equal((await f.apps.grant(f.companyOwner, f.app.id, f.stranger, undefined)).status, 'active');
    await assert.rejects(f.apps.grant(f.developer, f.app.id, f.stranger, undefined), appFails(404, 'application_not_found'));
    await assert.rejects(f.transfers.request(f.companyOwner, f.app.id, { organizationId: f.org.id }), appFails(409, 'application_already_organization_owned'));
    const owned = await f.transfers.forApplication(f.companyOwner, f.app.id);
    assert.deepEqual(owned.owner, { kind: 'organization', organizationId: f.org.id, organizationName: 'Receiving company' });
    assert.deepEqual(owned.eligibleOrganizations, []);
    const events = (await f.pool.query("SELECT action FROM application_events WHERE application_id=$1 AND action LIKE 'application.transfer%' ORDER BY id", [f.app.id])).rows;
    assert.deepEqual(events.map(row => row.action), ['application.transfer_requested', 'application.transfer_accepted']);
  } finally { await f.close(); }
});

test('a transfer can be declined, cancelled, and expires after its lifetime', live, async () => {
  const f = await fixture();
  try {
    const first = await f.transfers.request(f.developer, f.app.id, { organizationId: f.org.id });
    assert.equal((await f.transfers.decide(f.companyOwner, first.transfer.id, { decision: 'decline' })).status, 'declined');
    assert.equal((await f.pool.query('SELECT owner_organization_id FROM applications WHERE id=$1', [f.app.id])).rows[0].owner_organization_id, null);

    const second = await f.transfers.request(f.developer, f.app.id, { organizationId: f.org.id });
    await assert.rejects(f.transfers.cancel(f.stranger, f.app.id), appFails(404, 'application_not_found'));
    assert.equal((await f.transfers.cancel(f.developer, f.app.id)).transferId, second.transfer.id);
    await assert.rejects(f.transfers.cancel(f.developer, f.app.id), appFails(404, 'application_transfer_not_found'));

    const third = await f.transfers.request(f.developer, f.app.id, { organizationId: f.org.id });
    await f.pool.query("UPDATE application_transfers SET created_at=created_at-interval '8 days',expires_at=clock_timestamp()-interval '1 second' WHERE id=$1", [third.transfer.id]);
    assert.deepEqual((await f.transfers.incoming(f.companyOwner, f.org.id)).transfers, []);
    await assert.rejects(f.transfers.decide(f.companyOwner, third.transfer.id, { decision: 'accept' }), appFails(409, 'application_transfer_closed'));
    assert.equal((await f.transfers.forApplication(f.developer, f.app.id)).transfer, null);
    assert.equal((await f.pool.query('SELECT status FROM application_transfers WHERE id=$1', [third.transfer.id])).rows[0].status, 'expired');
    // A new request is possible after expiry.
    assert.equal((await f.transfers.request(f.developer, f.app.id, { organizationId: f.org.id })).transfer.status, 'pending');
  } finally { await f.close(); }
});
