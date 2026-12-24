import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { ApplicationError, ApplicationStore } from '../src/applications.js';
import { ExternalIdentityStore } from '../src/external-identities.js';
import { OrganizationStore } from '../src/organizations.js';
import { openIsolatedDatabase } from './isolated-database.js';

const live = { skip: !process.env.TEST_DATABASE_URL };
const fails = (status: number, code: string) => (error: unknown) =>
  error instanceof ApplicationError && error.status === status && error.code === code;

async function fixture() {
  const db = await openIsolatedDatabase();
  const store = new ExternalIdentityStore(db.pool);
  const apps = new ApplicationStore(db.pool, []);
  const [publisher, ama, kofi] = [randomUUID(), randomUUID(), randomUUID()];
  await db.pool.query("INSERT INTO persons(id,status) SELECT unnest($1::uuid[]),'active'", [[publisher, ama, kofi]]);
  const organizations = new OrganizationStore(db.pool);
  const company = async (name: string) => (await organizations.create(publisher, name)).id;
  const seller = await company('Example Trading');
  const app = async (name: string, organizationId = seller) => {
    const clientId = `outside-${randomUUID().slice(0, 8)}`;
    const { id } = await apps.request(publisher, { clientId, name, redirectUri: `https://${clientId}.example.test/callback`,
      logoutUri: `https://${clientId}.example.test/`, visibility: 'hidden', admission: 'authenticated_open', organizationId });
    await db.pool.query("UPDATE applications SET trust_class='external' WHERE id=$1", [id]);
    await store.register(id);
    return id;
  };
  const sell = (id: string, organizationId: string | null) => db.pool.query('UPDATE applications SET owner_organization_id=$2 WHERE id=$1', [id, organizationId]);
  return { ...db, store, app, company, seller, sell, ama, kofi };
}

test('unconfirmed apps each get their own stable private ID (PID-001)', live, async () => {
  const f = await fixture();
  try {
    const [shop, clinic] = [await f.app('Shop'), await f.app('Clinic')];
    const together = await Promise.all(Array.from({ length: 8 }, () => f.store.subjectFor(f.ama, shop)));
    assert.equal(new Set(together.map(row => row.subject)).size, 1);
    assert.match(together[0]!.subject, /^alx_[A-Za-z0-9_-]{43}$/);
    await f.store.register(shop);
    assert.deepEqual(await f.store.subjectFor(f.ama, shop), { subject: together[0]!.subject });
    assert.notEqual((await f.store.subjectFor(f.ama, clinic)).subject, together[0]!.subject);
    assert.notEqual((await f.store.subjectFor(f.kofi, shop)).subject, together[0]!.subject);
    assert.deepEqual(await f.store.sharingApplications(shop), []);
  } finally { await f.close(); }
});

test('apps share an ID only through a confirmed company, and a sale separates them', live, async () => {
  const f = await fixture();
  try {
    const [rewards, shop, clinic] = [await f.app('Rewards'), await f.app('Shop'), await f.app('Clinic', await f.company('Clinic Ltd'))];
    await f.store.subjectFor(f.kofi, shop);
    const shopId = (await f.store.subjectFor(f.ama, shop)).subject;
    const rewardsId = (await f.store.subjectFor(f.ama, rewards)).subject;
    assert.notEqual(rewardsId, shopId);

    // Shop has more people, so it keeps its IDs and Rewards takes them over.
    const confirmed = await f.store.confirmCompany(f.seller, ' Example Trading Ltd ', 'review-1');
    assert.deepEqual(confirmed.movedApplicationIds, [rewards]);
    assert.deepEqual(await f.store.subjectFor(f.ama, shop), { subject: shopId });
    const joined = await f.store.subjectFor(f.ama, rewards);
    assert.equal(joined.subject, shopId);
    assert.equal(joined.previousSubject, rewardsId);
    assert.deepEqual((await f.store.sharingApplications(shop)).map(row => row.name), ['Rewards']);
    assert.notEqual((await f.store.subjectFor(f.ama, clinic)).subject, shopId);
    // An app the company adds later joins at once.
    assert.deepEqual(await f.store.subjectFor(f.ama, await f.app('Later')), { subject: shopId });
    await assert.rejects(f.store.confirmCompany(f.seller, 'Again Ltd', 'review-2'), fails(409, 'company_already_confirmed'));

    // Kofi used only Shop. Selling Rewards must not hand its buyer Kofi's Shop ID.
    const buyer = await f.company('Buyer');
    await f.store.confirmCompany(buyer, 'Buyer Ltd', 'review-3');
    await f.sell(rewards, buyer);
    const sales = await Promise.all(Array.from({ length: 6 }, () => f.store.subjectFor(f.ama, rewards)));
    const sold = sales[0]!;
    assert.equal(new Set(sales.map(row => row.subject)).size, 1);
    assert.notEqual(sold.subject, shopId);
    assert.equal(sold.previousSubject, shopId);
    const days = (sold.handoverUntil!.getTime() - Date.now()) / 86_400_000;
    assert(days > 59.9 && days <= 60);
    assert.equal((await f.store.subjectFor(f.kofi, rewards)).previousSubject, undefined);
    assert.equal((await f.store.subjectFor(f.ama, shop)).subject, shopId);
    assert(!(await f.store.sharingApplications(shop)).some(row => row.name === 'Rewards'));

    // After the handover the old ID is no longer given out.
    await f.pool.query("UPDATE external_space_moves SET moved_at=now()-interval '61 days',handover_until=now()-interval '1 day'");
    assert.deepEqual(await f.store.subjectFor(f.ama, rewards), { subject: sold.subject });
  } finally { await f.close(); }
});

test('an unconfirmed owner also gets new IDs when it buys an app', live, async () => {
  const f = await fixture();
  try {
    const shop = await f.app('Shop');
    const before = (await f.store.subjectFor(f.ama, shop)).subject;
    await f.sell(shop, await f.company('Buyer'));
    const after = await f.store.subjectFor(f.ama, shop);
    assert.notEqual(after.subject, before);
    assert.equal(after.previousSubject, before);
    await f.sell(shop, null);
    await assert.rejects(f.store.subjectFor(f.ama, shop), fails(409, 'external_organization_required'));
  } finally { await f.close(); }
});

test('only outside apps and active people get a private ID, and nothing opens', live, async () => {
  const f = await fixture();
  try {
    const shop = await f.app('Shop');
    await assert.rejects(f.store.subjectFor(randomUUID(), shop), fails(403, 'identity_unavailable'));
    await f.pool.query("UPDATE persons SET status='suspended' WHERE id=$1", [f.kofi]);
    await assert.rejects(f.store.subjectFor(f.kofi, shop), fails(403, 'identity_unavailable'));
    await assert.rejects(f.store.subjectFor(f.ama, randomUUID()), fails(404, 'external_application_not_found'));
    await assert.rejects(f.store.confirmCompany(randomUUID(), 'Example Ltd', 'review-1'), fails(404, 'organization_not_found'));
    await assert.rejects(f.store.confirmCompany(f.seller, 'Example Ltd', ''), fails(400, 'review_reference_required'));
    await assert.rejects(f.store.confirmCompany(f.seller, 'x', 'review-1'), fails(400, 'invalid_company_name'));
    await f.pool.query("UPDATE applications SET trust_class='unreviewed' WHERE id=$1", [shop]);
    await assert.rejects(f.store.register(shop), fails(404, 'external_application_not_found'));
    await assert.rejects(f.store.subjectFor(f.ama, shop), fails(404, 'external_application_not_found'));
    // An outside app without a company can never be active, and neither can an unreviewed one.
    for (const change of ["trust_class='external',owner_organization_id=NULL", "trust_class='unreviewed'"]) await assert.rejects(f.pool.query(`UPDATE applications SET ${change},status='active',activated_at=now(),
      origin_verified_at=now() WHERE id=$1`, [shop]), (error: { code?: string }) => error.code === '23514');
  } finally { await f.close(); }
});
