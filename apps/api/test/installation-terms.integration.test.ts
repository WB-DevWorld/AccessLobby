import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { openIsolatedDatabase } from './isolated-database.js';
import { ApplicationError, ApplicationStore } from '../src/applications.js';
import { OrganizationStore } from '../src/organizations.js';
import { OrganizationInstallationStore } from '../src/organization-installations.js';

const live = { skip: !process.env.TEST_DATABASE_URL };
const fails = (status: number, code: string) => (error: unknown) =>
  error instanceof ApplicationError && error.status === status && error.code === code;

async function fixture() {
  const db = await openIsolatedDatabase();
  const apps = new ApplicationStore(db.pool, ['accesslobby-web']);
  const organizations = new OrganizationStore(db.pool);
  const installations = new OrganizationInstallationStore(db.pool);
  const people = Array.from({ length: 6 }, () => randomUUID());
  const [publisherOwner, aOwner, aAdmin, aStaff, bOwner, outsider] = people as [string, string, string, string, string, string];
  await db.pool.query("INSERT INTO persons(id,status) SELECT unnest($1::uuid[]),'active'", [people]);
  const publisher = await organizations.create(publisherOwner, 'Publisher');
  const companyA = await organizations.create(aOwner, 'Company A');
  const companyB = await organizations.create(bOwner, 'Company B');
  await db.pool.query(`INSERT INTO organization_memberships(organization_id,person_id,role,status)
    VALUES($1,$2,'administrator','active'),($1,$3,'member','active')`, [companyA.id, aAdmin, aStaff]);
  const clientId = `install-${randomUUID().slice(0, 8)}`;
  const app = await apps.request(publisherOwner, { clientId, name: 'Shared app', redirectUri: `https://${clientId}.example.test/callback`,
    logoutUri: `https://${clientId}.example.test/`, visibility: 'hidden', admission: 'grant_required', organizationId: publisher.id });
  await db.pool.query("UPDATE applications SET status='active',trust_class='first_party',activated_at=now(),origin_verified_at=now() WHERE id=$1", [app.id]);
  const openPeriods = async (orgId: string, personId: string) => (await db.pool.query<{ id: string; revision: string; origin: string }>(
    'SELECT id,revision::text,origin FROM organization_membership_periods WHERE organization_id=$1 AND person_id=$2 AND ended_at IS NULL', [orgId, personId])).rows;
  return { ...db, apps, organizations, installations, publisherOwner, aOwner, aAdmin, aStaff, bOwner, outsider, publisher, companyA, companyB, app, openPeriods };
}

test('two companies each confirm their own installation of one app and cannot see each other (INST-001)', live, async () => {
  const f = await fixture();
  try {
    // Only the publisher's managers can offer, and only an organization's app.
    await assert.rejects(f.installations.offer(f.aOwner, f.app.id, { customerOrganizationId: f.companyA.id }), fails(404, 'application_not_found'));
    await assert.rejects(f.installations.offer(f.publisherOwner, f.app.id, { customerOrganizationId: f.companyA.id, extra: 1 }), fails(400, 'invalid_installation_offer'));
    await assert.rejects(f.installations.offer(f.publisherOwner, f.app.id, { customerOrganizationId: randomUUID() }), fails(404, 'organization_not_found'));
    const a = (await f.installations.offer(f.publisherOwner, f.app.id, { customerOrganizationId: f.companyA.id })).installation;
    const b = (await f.installations.offer(f.publisherOwner, f.app.id, { customerOrganizationId: f.companyB.id })).installation;
    assert.equal(a.state, 'offered'); assert.equal(a.revision, '1'); assert.equal(a.publisherOrganizationId, f.publisher.id);
    await assert.rejects(f.installations.offer(f.publisherOwner, f.app.id, { customerOrganizationId: f.companyA.id }), fails(409, 'installation_exists'));

    // Each customer sees and decides only its own.
    assert.deepEqual((await f.installations.forOrganization(f.aAdmin, f.companyA.id)).installations.map(i => i.id), [a.id]);
    await assert.rejects(f.installations.forOrganization(f.aStaff, f.companyA.id), fails(404, 'organization_not_found'));
    await assert.rejects(f.installations.forOrganization(f.aOwner, f.companyB.id), fails(404, 'organization_not_found'));
    await assert.rejects(f.installations.decide(f.aOwner, b.id, { decision: 'accept', expectedRevision: '1', workspaceBindingRef: 'ws/b' }), fails(404, 'installation_not_found'));
    await assert.rejects(f.installations.decide(f.aStaff, a.id, { decision: 'accept', expectedRevision: '1', workspaceBindingRef: 'ws/a' }), fails(404, 'installation_not_found'));
    await assert.rejects(f.installations.decide(f.aAdmin, a.id, { decision: 'accept', expectedRevision: '2', workspaceBindingRef: 'ws/a' }), fails(409, 'stale_installation'));
    await assert.rejects(f.installations.decide(f.aAdmin, a.id, { decision: 'accept', expectedRevision: '1', workspaceBindingRef: 'x' }), fails(400, 'invalid_installation_decision'));
    const confirmedA = (await f.installations.decide(f.aAdmin, a.id, { decision: 'accept', expectedRevision: '1', workspaceBindingRef: 'workspace/a' })).installation;
    assert.equal(confirmedA.state, 'confirmed'); assert.equal(confirmedA.revision, '2'); assert.equal(confirmedA.workspaceBindingRef, 'workspace/a');
    await assert.rejects(f.installations.decide(f.aAdmin, a.id, { decision: 'decline', expectedRevision: '2' }), fails(409, 'installation_closed'));
    // One workspace per app: company B cannot bind A's workspace.
    await assert.rejects(f.installations.decide(f.bOwner, b.id, { decision: 'accept', expectedRevision: '1', workspaceBindingRef: 'workspace/a' }), fails(409, 'workspace_already_bound'));
    // Declined, then offered again and accepted.
    await f.installations.decide(f.bOwner, b.id, { decision: 'decline', expectedRevision: '1' });
    const retry = (await f.installations.offer(f.publisherOwner, f.app.id, { customerOrganizationId: f.companyB.id })).installation;
    assert.notEqual(retry.id, b.id);
    await f.installations.decide(f.bOwner, retry.id, { decision: 'accept', expectedRevision: '1', workspaceBindingRef: 'workspace/b' });
    assert.deepEqual((await f.installations.forApplication(f.publisherOwner, f.app.id)).installations.map(i => [i.organizationId, i.state]).sort(),
      [[f.companyA.id, 'confirmed'], [f.companyB.id, 'confirmed'], [f.companyB.id, 'declined']].sort());

    // Terms are readable only for a confirmed installation's own organization members.
    const term = await f.installations.currentTerm(f.aAdmin, a.id, f.aStaff);
    assert.equal(term.revision, '1');
    await assert.rejects(f.installations.currentTerm(f.bOwner, a.id, f.aStaff), fails(404, 'installation_not_found'));
    await assert.rejects(f.installations.currentTerm(f.aAdmin, a.id, f.bOwner), fails(404, 'term_not_found'));
    assert.equal((await f.installations.currentTerm(f.publisherOwner, a.id, f.aStaff)).termId, term.termId);

    // A customer cannot change the publisher, the app or the customer, and history is never deleted.
    await assert.rejects(f.pool.query('UPDATE organization_installations SET publisher_organization_id=$2,revision=revision+1 WHERE id=$1', [a.id, f.companyA.id]));
    await assert.rejects(f.pool.query('DELETE FROM organization_installations WHERE id=$1', [a.id]));
    // Either side ends it; the customer then reads nothing for it.
    await f.installations.end(f.aOwner, a.id, { expectedRevision: '2' });
    await assert.rejects(f.installations.currentTerm(f.aAdmin, a.id, f.aStaff), fails(404, 'installation_not_found'));
    await assert.rejects(f.installations.end(f.publisherOwner, a.id, { expectedRevision: '3' }), fails(409, 'installation_closed'));

    // Each change is an event on the installation's stream.
    const kinds = (await f.pool.query('SELECT kind FROM authority_events WHERE scope_id=$1 ORDER BY revision', [a.id])).rows.map(r => r.kind);
    assert.deepEqual(kinds, ['installation.offered', 'installation.confirmed', 'installation.ended']);
  } finally { await f.close(); }
});

test('membership periods: leave and rejoin with the same role opens a new, distinct period; replay keeps closed ones closed (INST-001)', live, async () => {
  const f = await fixture();
  try {
    // Founding and joining open one period each.
    assert.equal((await f.openPeriods(f.companyA.id, f.aOwner)).length, 1);
    const [first] = await f.openPeriods(f.companyA.id, f.aStaff);
    assert.equal(first!.origin, 'joined');
    // A role change advances the period, not a new one.
    await f.organizations.changeRole(f.aOwner, f.companyA.id, f.aStaff, 'administrator');
    await f.organizations.changeRole(f.aOwner, f.companyA.id, f.aStaff, 'member');
    assert.deepEqual(await f.openPeriods(f.companyA.id, f.aStaff), [{ ...first!, revision: '3' }]);
    // Leaving closes it; rejoining with the same role opens a new one.
    await f.organizations.leaveOrRemove(f.aStaff, f.companyA.id, f.aStaff);
    assert.equal((await f.openPeriods(f.companyA.id, f.aStaff)).length, 0);
    await f.pool.query("UPDATE organization_memberships SET status='active',ended_at=NULL,role='member',joined_at=now() WHERE organization_id=$1 AND person_id=$2", [f.companyA.id, f.aStaff]);
    const [second] = await f.openPeriods(f.companyA.id, f.aStaff);
    assert.ok(second); assert.notEqual(second.id, first!.id); assert.equal(second.revision, '1');
    const all = (await f.pool.query<{ id: string; end_reason: string | null }>(
      'SELECT id,end_reason FROM organization_membership_periods WHERE organization_id=$1 AND person_id=$2 ORDER BY started_at', [f.companyA.id, f.aStaff])).rows;
    assert.deepEqual(all, [{ id: first!.id, end_reason: 'left' }, { id: second.id, end_reason: null }]);
    // Removal closes the new one as removed.
    await f.organizations.leaveOrRemove(f.aOwner, f.companyA.id, f.aStaff);
    // Replaying the migration adds nothing and reopens nothing.
    const before = (await f.pool.query('SELECT count(*)::int AS n FROM organization_membership_periods')).rows[0].n;
    const sql = await readFile(new URL('../migrations/036_organization_installations.sql', import.meta.url), 'utf8');
    await f.pool.query(sql);
    assert.equal((await f.pool.query('SELECT count(*)::int AS n FROM organization_membership_periods')).rows[0].n, before);
    assert.equal((await f.openPeriods(f.companyA.id, f.aStaff)).length, 0);
    // A closed period never reopens or changes, and periods are never deleted.
    await assert.rejects(f.pool.query('UPDATE organization_membership_periods SET ended_at=NULL,end_reason=NULL WHERE id=$1', [first!.id]));
    await assert.rejects(f.pool.query('DELETE FROM organization_membership_periods WHERE id=$1', [second.id]));
    // Exactly one open period for every active membership, and none for an ended one.
    const mismatched = (await f.pool.query(`SELECT m.organization_id FROM organization_memberships m
      LEFT JOIN organization_membership_periods p ON p.organization_id=m.organization_id AND p.person_id=m.person_id AND p.ended_at IS NULL
      GROUP BY m.organization_id,m.person_id,m.status HAVING count(p.id) <> CASE WHEN m.status='active' THEN 1 ELSE 0 END`)).rowCount;
    assert.equal(mismatched, 0);
  } finally { await f.close(); }
});

test('the baseline gives existing active members one open period and ended members none (INST-001)', live, async () => {
  const f = await fixture();
  try {
    // Simulate a database from before 036: no periods yet.
    await f.pool.query('ALTER TABLE organization_membership_periods DISABLE TRIGGER organization_membership_periods_guard');
    await f.pool.query('TRUNCATE organization_membership_periods CASCADE');
    await f.pool.query('ALTER TABLE organization_membership_periods ENABLE TRIGGER organization_membership_periods_guard');
    await f.pool.query('ALTER TABLE organization_memberships DISABLE TRIGGER organization_memberships_period');
    await f.pool.query("UPDATE organization_memberships SET status='left',ended_at=now() WHERE organization_id=$1 AND person_id=$2", [f.companyA.id, f.aStaff]);
    await f.pool.query('ALTER TABLE organization_memberships ENABLE TRIGGER organization_memberships_period');
    const sql = await readFile(new URL('../migrations/036_organization_installations.sql', import.meta.url), 'utf8');
    await f.pool.query(sql);
    const [owner] = await f.openPeriods(f.companyA.id, f.aOwner);
    assert.equal(owner?.origin, 'existing');
    assert.equal((await f.openPeriods(f.companyA.id, f.aStaff)).length, 0);
    const joined = (await f.pool.query('SELECT p.started_at=m.joined_at AS same FROM organization_membership_periods p JOIN organization_memberships m USING (organization_id,person_id) WHERE p.person_id=$1', [f.aAdmin])).rows[0];
    assert.equal(joined.same, true);
  } finally { await f.close(); }
});
