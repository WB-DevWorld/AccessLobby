import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import type { Pool } from 'pg';
import { ApplicationDirectoryStore } from '../src/application-directory.js';
import type { AuthenticatedSubject } from '../src/auth.js';
import { manageOperatorRole } from '../src/manage-operator.js';
import { OperatorStore } from '../src/operators.js';
import { OrganizationDirectoryStore, parseCombinedDirectoryQuery } from '../src/organization-directory.js';
import { OrganizationInspectionStore } from '../src/organization-inspection.js';
import { OrganizationStore } from '../src/organizations.js';
import { PlatformDirectoryStore } from '../src/platform-directory.js';
import { openIsolatedDatabase } from './isolated-database.js';

const live = { skip: !process.env.TEST_DATABASE_URL };
const refused = (status: number, code: string) => (error: any) => error?.status === status && error?.code === code;
const description = 'We cook lunch for offices in the city.';

async function person(pool: Pool): Promise<{ id: string; actor: AuthenticatedSubject }> {
  const id = randomUUID(), subject = `org-directory-${id}`, now = Math.floor(Date.now() / 1000);
  await pool.query("INSERT INTO persons(id,status) VALUES($1,'active')", [id]);
  await pool.query("INSERT INTO iam_subject_links(issuer,subject,person_id) VALUES('https://directory.invalid',$2,$1)", [id, subject]);
  return { id, actor: { issuer: 'https://directory.invalid', subject, client: 'accesslobby-web', sid: `sid-${id}`, issuedAt: now - 1, expiresAt: now + 600 } };
}
async function listedApp(pool: Pool, owner: string, name: string, text: string, organization: string | null = null) {
  const id = randomUUID(), clientId = `dir-${id.slice(0, 8)}`;
  await pool.query(`INSERT INTO applications(id,client_id,name,owner_person_id,owner_organization_id,redirect_uri,logout_uri,visibility,admission,origin_challenge,status,trust_class,
      activated_at,origin_verified_at,origin_verified_host)
    VALUES($1,$2,$3,$4,$5,$6,$7,'discoverable','authenticated_open','private-challenge','active','first_party',now(),now(),'_accesslobby-verify.x')`,
  [id, clientId, name, owner, organization, `https://${clientId}.example.org/callback`, `https://${clientId}.example.org/`]);
  await pool.query('INSERT INTO application_directory_entries(application_id,description,listed,changed_by) VALUES($1,$2,true,$3)', [id, text, owner]);
  return { id, clientId };
}

test('combined directory input is bounded, and a cursor belongs to one kind', () => {
  const cursor = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url'), id = randomUUID();
  assert.deepEqual(parseCombinedDirectoryQuery({ q: ' lunch ' }), { q: 'lunch', kind: null, category: null, after: null });
  assert.deepEqual(parseCombinedDirectoryQuery({ kind: 'apps', after: cursor([1, 'a', id]) }), { q: '', kind: 'apps', category: null, after: { rank: 1, key: 'a', id } });
  for (const bad of [null, [], { q: ['a'] }, { q: 'x'.repeat(81) }, { q: 'a\nb' }, { q: '\ud800' }, { kind: 'people' }, { kind: ['apps'] }, { after: cursor([0, 'a', id]) },
    { kind: 'apps', after: 'bad' }, { kind: 'apps', after: cursor(['a', id]) }, { kind: 'apps', after: cursor([2, 'a', id]) }, { kind: 'apps', after: cursor([0, 'a\0', id]) }, { status: 'x' }]) {
    assert.throws(() => parseCombinedDirectoryQuery(bad), refused(400, 'invalid_directory_query'), JSON.stringify(bad));
  }
});

test('an organization is public only while an owner chooses it, and only its own words are shown', live, async () => {
  const { pool, close } = await openIsolatedDatabase(), organizations = new OrganizationStore(pool);
  const directory = new OrganizationDirectoryStore(pool, organizations), apps = new ApplicationDirectoryStore(pool);
  const names = async (query = {}) => (await directory.search(query)).organizations!.items.map(row => row.name);
  try {
    const owner = await person(pool), admin = await person(pool), member = await person(pool), stranger = await person(pool);
    const org = await organizations.create(owner.id, 'Kitchen 100%', owner.actor, { organizationType: 'business', businessCategory: 'Catering' });
    await pool.query(`INSERT INTO organization_memberships(organization_id,person_id,role,status) VALUES($1,$2,'administrator','active'),($1,$3,'member','active')`, [org.id, admin.id, member.id]);
    const change = (body: object, who = owner) => directory.change(who.id, org.id, body, who.actor);
    const wanted = { description, listed: true, expectedVersion: '0' };

    assert.deepEqual(await names(), []);
    const before = await directory.detail(admin.id, org.id, admin.actor);
    assert.deepEqual([before.canChange, before.listing.listed, before.listing.publicId, before.listing.version], [false, false, null, '0']);
    await assert.rejects(change(wanted, admin), refused(403, 'organization_owner_required'));
    await assert.rejects(change(wanted, member), refused(403, 'membership_permission_denied'));
    await assert.rejects(directory.detail(member.id, org.id, member.actor), refused(403, 'membership_permission_denied'));
    await assert.rejects(change(wanted, stranger), refused(404, 'organization_not_found'));
    await assert.rejects(change({ ...wanted, description: '' }), refused(400, 'organization_description_required'));
    for (const text of ['short', 'Visit https://pay.example now', 'Call 024 123 4567 today please', 'x'.repeat(281), 'Reversed \u202etext here']) {
      await assert.rejects(change({ ...wanted, description: text }), refused(400, 'invalid_organization_description'), text);
    }
    for (const body of [{ description, listed: true }, { ...wanted, listed: 'true' }, { ...wanted, extra: 1 }, { ...wanted, expectedVersion: 0 }]) {
      await assert.rejects(change(body), refused(400, 'invalid_organization_listing'));
    }

    assert.equal((await change({ ...wanted, listed: false })).changed, true);
    assert.deepEqual(await names(), [], 'a description alone lists nothing');
    const listed = await change({ ...wanted, expectedVersion: '1' }), publicId = listed.listing.publicId!;
    assert.deepEqual([listed.changed, listed.listing.listed, listed.listing.version], [true, true, '2']);
    assert.equal((await change({ ...wanted, expectedVersion: '1' })).changed, false, 'same request sent twice');
    await assert.rejects(change({ ...wanted, listed: false, expectedVersion: '1' }), refused(409, 'stale_organization_listing'));

    // Exactly these fields: no internal ID, person, contact or member count.
    assert.notEqual(publicId, org.id);
    const shown = { id: publicId, name: 'Kitchen 100%', description, organizationType: 'business', businessCategory: 'Catering' };
    assert.deepEqual((await directory.search({})).organizations, { items: [shown], nextCursor: null });
    assert.deepEqual((await directory.published(publicId)).organization, { ...shown, applications: [], moreApplications: false });
    for (const id of [org.id, randomUUID(), 'x', '../x']) await assert.rejects(directory.published(id), refused(404, 'organization_not_found'));

    // Its listed apps name it. A personal app names nobody, and neither does an app of an unlisted organization.
    const own = await listedApp(pool, owner.id, 'Lunch', 'Order lunch from places near you.', org.id);
    const personal = await listedApp(pool, owner.id, 'Ledger', 'Record what customers owe you.');
    assert.deepEqual((await directory.published(publicId)).organization.applications.map(app => app.clientId), [own.clientId]);
    assert.deepEqual((await directory.search({ kind: 'apps' })).applications!.items.map(app => [app.name, app.organization]), [['Ledger', null], ['Lunch', { id: publicId, name: 'Kitchen 100%' }]]);
    assert.deepEqual((await apps.publishedApplication(own.clientId)).application.organization, { id: publicId, name: 'Kitchen 100%' });
    assert.equal((await apps.publishedApplication(personal.clientId)).application.organization, null);

    // Nobody able to take it down, or a suspended organization, takes it down.
    const gone = async (reason: string) => {
      assert.deepEqual(await names(), [], reason);
      await assert.rejects(directory.published(publicId), refused(404, 'organization_not_found'));
    };
    await pool.query("UPDATE persons SET status='suspended' WHERE id=$1", [owner.id]);
    await gone('no owner can act');
    assert.equal((await apps.publishedApplication(own.clientId)).application.organization, null);
    await pool.query("UPDATE persons SET status='active' WHERE id=$1", [owner.id]);
    await pool.query("UPDATE organizations SET status='suspended' WHERE id=$1", [org.id]);
    await gone('suspended');
    await pool.query("UPDATE organizations SET status='active' WHERE id=$1", [org.id]);
    assert.deepEqual(await names(), ['Kitchen 100%']);
    await change({ ...wanted, listed: false, expectedVersion: '2' });
    await gone('the owner turned it off');
    // The page keeps its address when it is listed again.
    assert.equal((await change({ ...wanted, expectedVersion: '3' })).listing.publicId, publicId);
    assert.deepEqual((await pool.query("SELECT action FROM organization_events WHERE organization_id=$1 AND action ~ 'listed|description' ORDER BY id", [org.id])).rows.map(row => row.action),
      ['organization.description_changed', 'organization.listed_publicly', 'organization.unlisted', 'organization.listed_publicly']);
  } finally { await close(); }
});

test('one search finds apps and organizations by every word, names first, and pages each kind', live, async () => {
  const { pool, close } = await openIsolatedDatabase(), organizations = new OrganizationStore(pool), directory = new OrganizationDirectoryStore(pool, organizations);
  const found = async (query: object) => { const page = await directory.search(query); return [page.applications?.items.map(row => row.name), page.organizations?.items.map(row => row.name)]; };
  try {
    const owner = await person(pool);
    const list = async (name: string, text: string, businessCategory: string | null = null) => {
      const org = await organizations.create(owner.id, name, owner.actor, { organizationType: null, businessCategory });
      await directory.change(owner.id, org.id, { description: text, listed: true, expectedVersion: '0' }, owner.actor);
    };
    await listedApp(pool, owner.id, 'Zebra lunch', 'Order food from places near you.');
    await listedApp(pool, owner.id, 'Atlas', 'Maps with every lunch place in town.');
    await listedApp(pool, owner.id, 'Ledger 5_0', 'Record what customers owe you.');
    await list('Mensah Kitchens', 'Lunch for offices in the city.', 'Catering');
    await list('Lunch Club', 'People who meet to eat and talk.');
    await organizations.create(owner.id, 'Unlisted lunch company', owner.actor);

    assert.deepEqual(await found({ q: 'LUNCH' }), [['Zebra lunch', 'Atlas'], ['Lunch Club', 'Mensah Kitchens']]);
    assert.deepEqual(await found({ q: 'city lunch' }), [[], ['Mensah Kitchens']], 'every word, in any order');
    assert.deepEqual(await found({ q: 'catering' }), [[], ['Mensah Kitchens']]);
    assert.deepEqual(await found({ q: '5_0' }), [['Ledger 5_0'], []]);
    assert.deepEqual(await found({ q: '%' }), [[], []]);
    assert.deepEqual(await found({ q: 'unlisted' }), [[], []]);
    assert.deepEqual(await found({ q: 'lunch', kind: 'apps' }), [['Zebra lunch', 'Atlas'], undefined]);
    assert.deepEqual(await found({ q: 'lunch', kind: 'organizations' }), [undefined, ['Lunch Club', 'Mensah Kitchens']]);

    for (let i = 0; i < 28; i++) await listedApp(pool, owner.id, i % 2 ? `Batch ${i % 5}` : `Other ${i % 5}`, 'One of a batch of sample apps.');
    const all: string[] = []; let after: string | null = '';
    const first = await directory.search({ q: 'batch' });
    assert.equal(first.applications!.items.length, 10);
    // The short first group and the full pages use the same place in the list.
    all.push(...first.applications!.items.map(row => row.clientId)); after = first.applications!.nextCursor;
    while (after) { const page: Awaited<ReturnType<typeof directory.search>> = await directory.search({ q: 'batch', kind: 'apps', after }); all.push(...page.applications!.items.map(row => row.clientId)); after = page.applications!.nextCursor; }
    assert.deepEqual([all.length, new Set(all).size], [28, 28]);
  } finally { await close(); }
});

test('an operator takes a listing down and keeps it down, and a closed directory tells visitors nothing', live, async () => {
  const { pool, close } = await openIsolatedDatabase(), organizations = new OrganizationStore(pool), directory = new OrganizationDirectoryStore(pool, organizations);
  try {
    const owner = await person(pool), staff = await person(pool), reader = await person(pool), operators = new OperatorStore(pool);
    await manageOperatorRole(pool, staff.id, 'grant', 'platform_owner', 'directory-fixture');
    await manageOperatorRole(pool, reader.id, 'grant', 'support_reader', 'directory-fixture');
    const org = await organizations.create(owner.id, 'Not really a bank', owner.actor), other = await organizations.create(owner.id, 'Never listed', owner.actor);
    const change = (body: object) => directory.change(owner.id, org.id, { description, ...body }, owner.actor);
    const publicId = (await change({ listed: true, expectedVersion: '0' })).listing.publicId!;
    const block = { blocked: true, reference: 'case:12', expectedVersion: '1' };

    await assert.rejects(directory.moderate(reader.id, org.id, block), refused(403, 'operator_access_denied'));
    await assert.rejects(directory.moderate(owner.id, org.id, block), refused(403, 'operator_access_denied'));
    await assert.rejects(directory.moderate(staff.id, org.id, block, { client: 'accesslobby-web', acr: '1' } as unknown as AuthenticatedSubject), refused(403, 'operator_step_up_required'));
    await assert.rejects(directory.moderate(staff.id, other.id, { ...block, expectedVersion: '0' }), refused(404, 'organization_listing_not_found'));
    await assert.rejects(directory.moderate(staff.id, org.id, { ...block, expectedVersion: '9' }), refused(409, 'stale_organization_listing'));
    for (const body of [null, {}, { ...block, blocked: 'yes' }, { ...block, reference: 'a b' }, { ...block, extra: 1 }]) {
      await assert.rejects(directory.moderate(staff.id, org.id, body), refused(400, 'invalid_organization_listing'));
    }
    const down = await directory.moderate(staff.id, org.id, block);
    assert.deepEqual([down.changed, down.directory.blocked, down.directory.listed, down.directory.version], [true, true, false, '2']);
    assert.equal((await directory.moderate(staff.id, org.id, block)).changed, false, 'the same decision sent twice is confirmed');
    await assert.rejects(directory.published(publicId), refused(404, 'organization_not_found'));
    await assert.rejects(change({ listed: true, expectedVersion: '2' }), refused(409, 'organization_listing_blocked'));
    assert.equal((await directory.detail(owner.id, org.id, owner.actor)).listing.blocked, true);
    assert.equal((await new OrganizationInspectionStore(pool, operators).detail(reader.id, org.id)).organization.directory.blocked, true);
    // Allowing it again leaves the choice to the owner.
    assert.equal((await directory.moderate(staff.id, org.id, { blocked: false, reference: 'case:12', expectedVersion: '2' })).directory.listed, false);
    assert.equal((await change({ listed: true, expectedVersion: '3' })).listing.listed, true);
    assert.deepEqual((await pool.query("SELECT action FROM operator_audit_events WHERE target_type='organization' ORDER BY id")).rows.map(row => row.action),
      ['operator.organization_listing.blocked', 'operator.organization_listing.allowed']);

    await new PlatformDirectoryStore(pool, operators).change(staff.id, { openToEveryone: false, reference: 'close-001', expectedVersion: '0' });
    for (const id of [publicId, randomUUID(), 'x']) await assert.rejects(directory.published(id), refused(403, 'directory_sign_in_required'));
    await assert.rejects(directory.search({ q: 'bank' }), refused(403, 'directory_sign_in_required'));
    assert.equal((await directory.search({ q: 'bank' }, true)).organizations!.items.length, 1);
    assert.equal((await directory.published(publicId, true)).organization.name, 'Not really a bank');
  } finally { await close(); }
});
