import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { openIsolatedDatabase } from './isolated-database.js';
import { OrganizationError, OrganizationStore } from '../src/organizations.js';
import { OrganizationWorkspaceStore } from '../src/organization-workspace.js';
import { OrganizationInspectionStore } from '../src/organization-inspection.js';
import { OperatorStore } from '../src/operators.js';
import { manageOperatorRole } from '../src/manage-operator.js';
import { membershipsContract, organizationTypes, parseBusinessCategory, parseOrganizationCreateBody,
  parseOrganizationProfileBody, parseOrganizationType } from '../src/organization-profile.js';
import type { AuthenticatedSubject } from '../src/auth.js';

const denied = (status: number, code: string) => (error: unknown) =>
  error instanceof OrganizationError && error.status === status && error.code === code;

test('organisation type parsers accept exactly the ten codes and bounded category text', () => {
  assert.deepEqual([...organizationTypes], ['business', 'sole_proprietor', 'nonprofit', 'educational_institution', 'association',
    'cooperative', 'community_organization', 'government_institution', 'project_organization', 'informal_group']);
  for (const type of organizationTypes) assert.equal(parseOrganizationType(type), type);
  assert.equal(parseOrganizationType(null), null);
  for (const bad of ['', 'supplier', 'marketplace_seller', 'logistics_company', 'warehouse_partner', 'agency', 'family', 'household',
    'Business', ' business', 'other', 1, true, {}, ['business']]) {
    assert.throws(() => parseOrganizationType(bad), denied(400, 'invalid_organization_type'), String(bad));
  }
  assert.equal(parseBusinessCategory('  Hardware retail  '), 'Hardware retail');
  assert.equal(parseBusinessCategory('Salon'), 'Salon');
  assert.equal(parseBusinessCategory('é'.repeat(80)), 'é'.repeat(80));
  assert.equal(parseBusinessCategory(null), null);
  for (const bad of ['', ' ', 'x', ' x ', 'a'.repeat(81), 'Salon\nBarber', 'Tab\there', 'Bell\u0007', 'C1\u0085',
    'Hidden‮evil', 'Line break', 7, {}, []]) {
    assert.throws(() => parseBusinessCategory(bad), denied(400, 'invalid_business_category'), JSON.stringify(bad));
  }
});

test('create and profile bodies require exact keys', () => {
  assert.deepEqual(parseOrganizationCreateBody({ name: 'Shop' }), { name: 'Shop', profile: { organizationType: null, businessCategory: null } });
  assert.deepEqual(parseOrganizationCreateBody({ name: 'Shop', organizationType: 'business', businessCategory: ' Hardware retail ' }),
    { name: 'Shop', profile: { organizationType: 'business', businessCategory: 'Hardware retail' } });
  for (const bad of [null, [], 'Shop', { name: 'Shop', typeStatus: 'verified' }, { name: 'Shop', kind: 'business' }, { name: 'Shop', organization_type: 'business' }]) {
    assert.throws(() => parseOrganizationCreateBody(bad), denied(400, 'invalid_organization_request'), JSON.stringify(bad));
  }
  assert.throws(() => parseOrganizationCreateBody({ name: 'Shop', organizationType: 'supplier' }), denied(400, 'invalid_organization_type'));
  assert.deepEqual(parseOrganizationProfileBody({ organizationType: 'cooperative', businessCategory: null }),
    { organizationType: 'cooperative', businessCategory: null });
  assert.deepEqual(parseOrganizationProfileBody({ organizationType: 'cooperative', businessCategory: null, expected: { organizationType: null, businessCategory: 'Salon' } }),
    { organizationType: 'cooperative', businessCategory: null, expected: { organizationType: null, businessCategory: 'Salon' } });
  for (const bad of [{}, { organizationType: 'business' }, { businessCategory: 'Salon' },
    { organizationType: 'business', businessCategory: null, typeStatus: 'verified' },
    { organizationType: 'business', businessCategory: null, name: 'Rename' },
    { organizationType: 'business', businessCategory: null, expected: null }, { organizationType: 'business', businessCategory: null, expected: undefined },
    { organizationType: 'business', businessCategory: null, expected: { organizationType: 'business' } },
    { organizationType: 'business', expected: { organizationType: 'business', businessCategory: null } }, null, []]) {
    assert.throws(() => parseOrganizationProfileBody(bad), denied(400, 'invalid_organization_request'), JSON.stringify(bad));
  }
  assert.equal(membershipsContract(undefined), 'accesslobby.memberships.v0.1');
  assert.equal(membershipsContract('accesslobby.memberships.v0.1'), 'accesslobby.memberships.v0.1');
  assert.equal(membershipsContract('accesslobby.memberships.v0.2'), 'accesslobby.memberships.v0.2');
  for (const bad of ['', '2', 'v0.2', 'accesslobby.memberships.v0.3', 'accesslobby.memberships.v0.1, accesslobby.memberships.v0.2', ['accesslobby.memberships.v0.2']]) {
    assert.throws(() => membershipsContract(bad), denied(400, 'unsupported_memberships_contract'), String(bad));
  }
});

async function fixture() {
  const db = await openIsolatedDatabase();
  const people = Object.fromEntries(['owner', 'coowner', 'admin', 'member', 'outsider', 'operator'].map(key => [key, randomUUID()])) as Record<string, string>;
  await db.pool.query("INSERT INTO persons(id,status) SELECT unnest($1::uuid[]),'active'", [Object.values(people)]);
  const actors: Record<string, AuthenticatedSubject> = {};
  for (const [name, id] of Object.entries(people)) {
    actors[name] = { issuer: 'https://iam.organisation-types.example.test/realms/private', subject: randomUUID(), sid: randomUUID(),
      client: 'accesslobby-web', issuedAt: Math.floor(Date.now() / 1000) - 1, expiresAt: Math.floor(Date.now() / 1000) + 300 };
    await db.pool.query('INSERT INTO iam_subject_links(issuer,subject,person_id) VALUES($1,$2,$3)', [actors[name]!.issuer, actors[name]!.subject, id]);
  }
  return { ...db, people, actors, store: new OrganizationStore(db.pool) };
}

test('owner declares type and category; admin, member and outsider cannot; changes are audited and reset status',
  { skip: !process.env.TEST_DATABASE_URL }, async () => {
    const f = await fixture(), { store, people, actors, pool } = f;
    try {
      // Existing organizations and those created without a type keep NULL ("not set").
      const plain = await store.create(people.owner!, 'Plain organization', actors.owner);
      assert.deepEqual({ type: plain.organizationType, status: plain.typeStatus, category: plain.businessCategory },
        { type: null, status: 'self_described', category: null });
      const created = await store.create(people.owner!, 'Corner salon', actors.owner, { organizationType: 'sole_proprietor', businessCategory: 'Salon' });
      assert.equal(created.organizationType, 'sole_proprietor');
      const stored = (await pool.query('SELECT organization_type,type_status,business_category,type_declared_by,type_declared_at FROM organizations WHERE id=$1', [created.id])).rows[0];
      assert.equal(stored.type_declared_by, people.owner); assert(stored.type_declared_at instanceof Date);
      assert.equal(stored.type_status, 'self_described');
      await pool.query(`INSERT INTO organization_memberships(organization_id,person_id,role,status)
        VALUES($1,$2,'owner','active'),($1,$3,'administrator','active'),($1,$4,'member','active')`,
      [created.id, people.coowner, people.admin, people.member]);

      // Only an owner may change it.
      const change = { organizationType: 'business' as const, businessCategory: 'Hair and beauty' };
      await assert.rejects(store.updateProfile(people.admin!, created.id, change, actors.admin), denied(403, 'membership_permission_denied'));
      await assert.rejects(store.updateProfile(people.member!, created.id, change, actors.member), denied(403, 'membership_permission_denied'));
      await assert.rejects(store.updateProfile(people.outsider!, created.id, change, actors.outsider), denied(404, 'organization_not_found'));
      await assert.rejects(store.updateProfile(people.owner!, created.id, change, actors.admin), denied(401, 'session_ended'));
      await assert.rejects(store.updateProfile(people.owner!, created.id, change, { ...actors.owner!, client: 'peer-app' }), denied(403, 'first_party_only'));
      assert.equal((await store.detail(people.owner!, created.id, actors.owner)).organizationType, 'sole_proprietor');

      // A future verifier may move the status; a type change returns it to self_described.
      await pool.query("UPDATE organizations SET type_status='verified' WHERE id=$1", [created.id]);
      const sameType = await store.updateProfile(people.coowner!, created.id, { organizationType: 'sole_proprietor', businessCategory: 'Barber' }, actors.coowner);
      assert.deepEqual(sameType, { organizationId: created.id, organizationType: 'sole_proprietor', typeStatus: 'verified', businessCategory: 'Barber', changed: true });
      const changed = await store.updateProfile(people.coowner!, created.id, change, actors.coowner);
      assert.deepEqual(changed, { organizationId: created.id, organizationType: 'business', typeStatus: 'self_described', businessCategory: 'Hair and beauty', changed: true });
      const declared = (await pool.query('SELECT type_declared_by FROM organizations WHERE id=$1', [created.id])).rows[0];
      assert.equal(declared.type_declared_by, people.coowner);
      const unchanged = await store.updateProfile(people.owner!, created.id, change, actors.owner);
      assert.equal(unchanged.changed, false);
      // Two owners on the same page: the later save is refused and nothing is written.
      const seen = { organizationType: 'sole_proprietor' as const, businessCategory: 'Barber' };
      await assert.rejects(store.updateProfile(people.owner!, created.id, { organizationType: 'nonprofit', businessCategory: 'Barber', expected: seen }, actors.owner),
        denied(409, 'stale_organization_profile'));
      await assert.rejects(store.updateProfile(people.owner!, created.id, { ...change, businessCategory: 'Salon', expected: { ...change, businessCategory: 'Barber' } }, actors.owner),
        denied(409, 'stale_organization_profile'));
      assert.equal((await store.detail(people.owner!, created.id, actors.owner)).organizationType, 'business');
      // A repeated submission finds what it asked for; it is not a conflict.
      assert.equal((await store.updateProfile(people.owner!, created.id, { ...change, expected: seen }, actors.owner)).changed, false);
      const cleared = await store.updateProfile(people.owner!, created.id, { organizationType: null, businessCategory: null, expected: change }, actors.owner);
      assert.deepEqual(cleared, { organizationId: created.id, organizationType: null, typeStatus: 'self_described', businessCategory: null, changed: true });
      assert.deepEqual((await pool.query('SELECT type_declared_by,type_declared_at FROM organizations WHERE id=$1', [created.id])).rows[0],
        { type_declared_by: null, type_declared_at: null });

      const audit = await pool.query<{ action: string; actor_person_id: string; target_person_id: string | null }>(
        'SELECT action,actor_person_id,target_person_id FROM organization_events WHERE organization_id=$1 ORDER BY id', [created.id]);
      assert.deepEqual(audit.rows.map(row => [row.action, row.actor_person_id]), [
        ['organization.created', people.owner], ['organization.type_declared', people.owner], ['organization.category_changed', people.owner],
        ['organization.category_changed', people.coowner], ['organization.type_declared', people.coowner], ['organization.category_changed', people.coowner],
        ['organization.type_cleared', people.owner], ['organization.category_changed', people.owner],
      ]);
      assert(audit.rows.slice(1).every(row => row.target_person_id === null));
      assert.equal((await pool.query("SELECT count(*)::int AS count FROM organization_events WHERE organization_id=$1", [plain.id])).rows[0].count, 1);
    } finally { await f.close(); }
  });

test('database constraints refuse unknown types, unsafe categories and a status without a type',
  { skip: !process.env.TEST_DATABASE_URL }, async () => {
    const f = await fixture(), { store, people, pool } = f;
    try {
      const org = await store.create(people.owner!, 'Constraint fixture');
      const violates = (sql: string, params: unknown[]) => assert.rejects(pool.query(sql, params), (error: { code?: string }) => error.code === '23514');
      await violates("UPDATE organizations SET organization_type='supplier',type_declared_by=$2,type_declared_at=now() WHERE id=$1", [org.id, people.owner]);
      await violates("UPDATE organizations SET type_status='verified' WHERE id=$1", [org.id]);
      await violates("UPDATE organizations SET organization_type='business' WHERE id=$1", [org.id]);
      await violates("UPDATE organizations SET business_category='x' WHERE id=$1", [org.id]);
      await violates("UPDATE organizations SET business_category=' Salon' WHERE id=$1", [org.id]);
      await violates("UPDATE organizations SET business_category=$2 WHERE id=$1", [org.id, 'a'.repeat(81)]);
      await violates("UPDATE organizations SET business_category=$2 WHERE id=$1", [org.id, 'Line\nbreak']);
      await violates("UPDATE organizations SET organization_type='business',type_declared_by=$2,type_declared_at=now(),type_status='unknown' WHERE id=$1", [org.id, people.owner]);
      await pool.query("UPDATE organizations SET organization_type='business',type_declared_by=$2,type_declared_at=now(),type_status='pending',business_category=$3 WHERE id=$1",
        [org.id, people.owner, 'é'.repeat(80)]);
    } finally { await f.close(); }
  });

test('first-party reads, operator inspection and the self-scoped projection carry the profile; v0.1 stays id/name/role',
  { skip: !process.env.TEST_DATABASE_URL }, async () => {
    const f = await fixture(), { store, people, actors, pool } = f;
    try {
      const typed = await store.create(people.owner!, 'Village cooperative', actors.owner, { organizationType: 'cooperative', businessCategory: 'Cocoa farming' });
      const untyped = await store.create(people.owner!, 'Book club', actors.owner);
      const hidden = await store.create(people.outsider!, 'Unrelated nonprofit', actors.outsider, { organizationType: 'nonprofit', businessCategory: null });
      await pool.query("INSERT INTO organization_memberships(organization_id,person_id,role,status) VALUES($1,$2,'member','active')", [typed.id, people.member]);

      const workspace = new OrganizationWorkspaceStore(store);
      const overview = await workspace.overview(people.member!, typed.id, actors.member);
      assert.deepEqual(overview.organization, { id: typed.id, name: 'Village cooperative', organizationType: 'cooperative',
        typeStatus: 'self_described', businessCategory: 'Cocoa farming' });
      const detail = await store.detail(people.member!, typed.id, actors.member);
      assert.deepEqual([detail.organizationType, detail.typeStatus, detail.businessCategory], ['cooperative', 'self_described', 'Cocoa farming']);
      await assert.rejects(workspace.overview(people.member!, hidden.id, actors.member), denied(404, 'organization_not_found'));

      // v0.1: exactly the existing keys, in the existing order, for every organization.
      const v1 = await store.activeMemberships(people.owner!);
      assert.equal(JSON.stringify(v1), JSON.stringify([{ id: untyped.id, name: 'Book club', role: 'owner' }, { id: typed.id, name: 'Village cooperative', role: 'owner' }]));
      const peer = { ...actors.member!, client: 'peer-app', sid: undefined };
      assert.deepEqual(await store.activeMemberships(people.member!, peer), [{ id: typed.id, name: 'Village cooperative', role: 'member' }]);
      // v0.2: opt-in profile, still only the caller's own active memberships.
      assert.equal(JSON.stringify(await store.activeMemberships(people.member!, peer, true)), JSON.stringify([{ id: typed.id, name: 'Village cooperative', role: 'member',
        organizationStatus: 'active', organizationType: 'cooperative', typeStatus: 'self_described', businessCategory: 'Cocoa farming' }]));
      assert.deepEqual(await store.activeMemberships(people.owner!, undefined, true), [
        { id: untyped.id, name: 'Book club', role: 'owner', organizationStatus: 'active', organizationType: null, typeStatus: 'self_described', businessCategory: null },
        { id: typed.id, name: 'Village cooperative', role: 'owner', organizationStatus: 'active', organizationType: 'cooperative', typeStatus: 'self_described', businessCategory: 'Cocoa farming' }]);

      // A suspended organization: v0.1 still omits it; v0.2 includes it with organizationStatus 'suspended'.
      await pool.query("UPDATE organizations SET status='suspended' WHERE id=$1", [untyped.id]);
      assert.equal(JSON.stringify(await store.activeMemberships(people.owner!)), JSON.stringify([{ id: typed.id, name: 'Village cooperative', role: 'owner' }]));
      assert.deepEqual((await store.activeMemberships(people.owner!, undefined, true)).map(row => [row.id, row.organizationStatus]),
        [[untyped.id, 'suspended'], [typed.id, 'active']]);
      // Only the caller's own memberships appear.
      assert.deepEqual(await store.activeMemberships(people.outsider!, undefined, true), [{ id: hidden.id, name: 'Unrelated nonprofit', role: 'owner',
        organizationStatus: 'active', organizationType: 'nonprofit', typeStatus: 'self_described', businessCategory: null }]);
      // First-party reads of a suspended organization remain unavailable.
      await assert.rejects(workspace.overview(people.owner!, untyped.id, actors.owner), denied(404, 'organization_not_found'));
      await pool.query("UPDATE organizations SET status='active' WHERE id=$1", [untyped.id]);
      assert.deepEqual(await store.activeMemberships(people.admin!, undefined, true), []);
      await pool.query("UPDATE organization_memberships SET status='removed',ended_at=now() WHERE organization_id=$1 AND person_id=$2", [typed.id, people.member]);
      assert.deepEqual(await store.activeMemberships(people.member!, peer, true), []);
      // An ended membership stays hidden in v0.2 even when its organization is suspended.
      await pool.query("UPDATE organizations SET status='suspended' WHERE id=$1", [typed.id]);
      assert.deepEqual(await store.activeMemberships(people.member!, peer, true), []);
      await pool.query("UPDATE organizations SET status='active' WHERE id=$1", [typed.id]);

      await manageOperatorRole(pool, people.operator!, 'grant', 'support_reader', 'organisation-types-fixture');
      const inspection = new OrganizationInspectionStore(pool, new OperatorStore(pool));
      const inspected = await inspection.detail(people.operator!, typed.id, actors.operator);
      assert.equal(inspected.organization.organizationType, 'cooperative');
      assert.equal(inspected.organization.typeStatus, 'self_described');
      assert.equal(inspected.organization.businessCategory, 'Cocoa farming');
      assert.equal(inspected.organization.typeDeclaredByPersonId, people.owner);
      assert.match(String(inspected.organization.typeDeclaredAt), /^\d{4}-\d\d-\d\dT/);
      const events = await inspection.events(people.operator!, typed.id, undefined, actors.operator);
      assert.deepEqual(events.events.map(row => row.action).reverse(), ['organization.created', 'organization.type_declared', 'organization.category_changed']);
      const blank = await inspection.detail(people.operator!, untyped.id, actors.operator);
      assert.deepEqual([blank.organization.organizationType, blank.organization.typeDeclaredByPersonId, blank.organization.typeDeclaredAt], [null, null, null]);
    } finally { await f.close(); }
  });
