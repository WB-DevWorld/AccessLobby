import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { ApplicationError } from '../src/applications.js';
import { companyAccessFixture } from './company-access-fixture.js';

const live = { skip: !process.env.TEST_DATABASE_URL };
const fails = (status: number, code: string) => (error: unknown) =>
  error instanceof ApplicationError && error.status === status && error.code === code;
const inDays = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();

test('direct and group reasons are independent, with their own expiry and end (ASSIGN-001)', live, async () => {
  const f = await companyAccessFixture();
  try {
    const term = await f.termOf(f.a.id, f.aOwner);
    const finance = (await f.assignments.createGroup(f.aOwner, f.a.id, { label: 'Finance team', expectedInstallationRevision: f.a.revision })).id;
    await assert.rejects(f.assignments.createGroup(f.aOwner, f.a.id, { label: 'finance TEAM', expectedInstallationRevision: f.a.revision }), fails(409, 'group_label_taken'));
    await f.assignments.changeGroupMember(f.aOwner, f.a.id, finance, { termId: term, expectedGroupRevision: '1', operation: 'add' });
    // Order 1: group reason first, then direct; each keeps its own expiry.
    const group = await f.assignments.addReason(f.aOwner, f.a.id, { termId: term, capability: 'finance', expectedAuthorityRevision: await f.revisionOf(f.a.id, f.aOwner),
      expiresAt: inDays(30), source: { kind: 'group', groupId: finance } });
    await assert.rejects(f.assignments.addReason(f.aOwner, f.a.id, { termId: term, capability: 'finance', expectedAuthorityRevision: '1',
      expiresAt: inDays(10), source: { kind: 'direct' } }), fails(409, 'stale_authority'));
    const direct = await f.assignments.addReason(f.aOwner, f.a.id, { termId: term, capability: 'finance', expectedAuthorityRevision: group.revision,
      expiresAt: inDays(10), source: { kind: 'direct' } });
    const sales = await f.assignments.addReason(f.aOwner, f.a.id, { termId: term, capability: 'sales.read', expectedAuthorityRevision: direct.revision,
      expiresAt: inDays(10), source: { kind: 'direct' } });
    await assert.rejects(f.assignments.addReason(f.aOwner, f.a.id, { termId: term, capability: 'finance', expectedAuthorityRevision: sales.revision,
      expiresAt: inDays(5), source: { kind: 'direct' } }), fails(409, 'assignment_exists'));
    assert.deepEqual((await f.reasons(f.a.id, term, 'finance')).map(r => r.sourceKind).sort(), ['direct', 'group']);
    // Removing direct finance leaves the group reason.
    const ended = await f.assignments.endReason(f.aOwner, f.a.id, direct.id, { expectedAuthorityRevision: sales.revision });
    assert.equal(ended.changed, true);
    assert.deepEqual((await f.reasons(f.a.id, term, 'finance')).map(r => r.id), [group.id]);
    // Ending the group stay removes the group reason; sales and company B survive.
    const termB = await f.termOf(f.b.id, f.bOwner);
    await f.assignments.addReason(f.bOwner, f.b.id, { termId: termB, capability: 'finance', expectedAuthorityRevision: await f.revisionOf(f.b.id, f.bOwner),
      expiresAt: inDays(10), source: { kind: 'direct' } });
    await f.assignments.changeGroupMember(f.aOwner, f.a.id, finance, { termId: term, expectedGroupRevision: '2', operation: 'remove' });
    assert.deepEqual(await f.reasons(f.a.id, term, 'finance'), []);
    assert.equal((await f.reasons(f.a.id, term, 'sales.read')).length, 1);
    assert.equal((await f.reasons(f.b.id, termB, 'finance')).length, 1);
    // A re-add needs fresh reasons: the old group reason stays ended.
    await f.assignments.changeGroupMember(f.aOwner, f.a.id, finance, { termId: term, expectedGroupRevision: '3', operation: 'add' });
    assert.deepEqual(await f.reasons(f.a.id, term, 'finance'), []);
    // Order 2, in company B: direct first, then group; ending the group leaves direct.
    const bGroup = (await f.assignments.createGroup(f.bOwner, f.b.id, { label: 'Finance', expectedInstallationRevision: f.b.revision })).id;
    await f.assignments.changeGroupMember(f.bOwner, f.b.id, bGroup, { termId: termB, expectedGroupRevision: '1', operation: 'add' });
    await f.assignments.addReason(f.bOwner, f.b.id, { termId: termB, capability: 'finance', expectedAuthorityRevision: await f.revisionOf(f.b.id, f.bOwner),
      expiresAt: inDays(40), source: { kind: 'group', groupId: bGroup } });
    await f.assignments.changeGroupMember(f.bOwner, f.b.id, bGroup, { termId: termB, expectedGroupRevision: '2', operation: 'remove' });
    assert.deepEqual((await f.reasons(f.b.id, termB, 'finance')).map(r => r.sourceKind), ['direct']);
  } finally { await f.close(); }
});

test('unknown sources, other companies, ended periods, unconfirmed installations and exact expiry all refuse (ASSIGN-001)', live, async () => {
  const f = await companyAccessFixture();
  try {
    const term = await f.termOf(f.a.id, f.aOwner), termB = await f.termOf(f.b.id, f.bOwner);
    const rev = () => f.revisionOf(f.a.id, f.aOwner);
    // Company B's group or period cannot be used in company A's installation.
    const bGroup = (await f.assignments.createGroup(f.bOwner, f.b.id, { label: 'Sales', expectedInstallationRevision: f.b.revision })).id;
    await assert.rejects(f.assignments.addReason(f.aOwner, f.a.id, { termId: term, capability: 'finance', expectedAuthorityRevision: await rev(),
      expiresAt: inDays(5), source: { kind: 'group', groupId: bGroup } }), fails(409, 'not_in_group'));
    await assert.rejects(f.assignments.addReason(f.aOwner, f.a.id, { termId: termB, capability: 'finance', expectedAuthorityRevision: await rev(),
      expiresAt: inDays(5), source: { kind: 'direct' } }), fails(409, 'term_not_current'));
    await assert.rejects(f.assignments.changeGroupMember(f.aOwner, f.a.id, bGroup, { termId: term, expectedGroupRevision: '1', operation: 'add' }), fails(404, 'group_not_found'));
    await assert.rejects(f.pool.query(`INSERT INTO organization_assignments(id,installation_id,organization_id,term_id,capability,source_kind,expires_at,created_by)
      VALUES($1,$2,$3,$4,'finance','direct',now()+interval '1 day',$5)`, [randomUUID(), f.a.id, f.companyA.id, termB, f.aOwner]));
    // Unknown capability, a member who administers nothing, and another company's administrator.
    await assert.rejects(f.assignments.addReason(f.aOwner, f.a.id, { termId: term, capability: 'admin', expectedAuthorityRevision: await rev(),
      expiresAt: inDays(5), source: { kind: 'direct' } }), fails(400, 'invalid_assignment'));
    await assert.rejects(f.assignments.list(f.james, f.a.id), fails(404, 'installation_not_found'));
    await assert.rejects(f.assignments.list(f.bOwner, f.a.id), fails(404, 'installation_not_found'));
    await assert.rejects(f.assignments.list(f.publisherOwner, f.a.id), fails(404, 'installation_not_found'));

    // Exact expiry: a reason past its expiry no longer counts, with no write needed.
    await f.pool.query(`INSERT INTO organization_assignments(id,installation_id,organization_id,term_id,capability,source_kind,starts_at,expires_at,created_by)
      VALUES($1,$2,$3,$4,'project.read','direct',clock_timestamp()-interval '1 hour',clock_timestamp()+interval '3 seconds',$5)`,
    [randomUUID(), f.a.id, f.companyA.id, term, f.aOwner]);
    assert.equal((await f.reasons(f.a.id, term, 'project.read')).length, 1);
    // Three seconds, because a busy machine once needed more than the 0.3 this had before the first read.
    await new Promise(resolve => setTimeout(resolve, 3100));
    assert.equal((await f.reasons(f.a.id, term, 'project.read')).length, 0);

    // Leaving the company ends every reason of that period; rejoining starts with none.
    await f.assignments.addReason(f.aOwner, f.a.id, { termId: term, capability: 'studio.write', expectedAuthorityRevision: await rev(),
      expiresAt: inDays(5), source: { kind: 'direct' } });
    await f.organizations.leaveOrRemove(f.james, f.companyA.id, f.james);
    assert.equal((await f.pool.query("SELECT count(*)::int AS n FROM organization_assignments WHERE term_id=$1 AND ended_at IS NULL", [term])).rows[0].n, 0);
    await f.pool.query("UPDATE organization_memberships SET status='active',ended_at=NULL WHERE organization_id=$1 AND person_id=$2", [f.companyA.id, f.james]);
    const rejoined = await f.termOf(f.a.id, f.aOwner);
    assert.notEqual(rejoined, term);
    assert.deepEqual(await f.reasons(f.a.id, rejoined, 'studio.write'), []);
    assert.deepEqual(await f.reasons(f.a.id, term, 'studio.write'), []);

    // Ending the installation ends everything in it; B is untouched.
    await f.assignments.addReason(f.bOwner, f.b.id, { termId: termB, capability: 'studio.read', expectedAuthorityRevision: await f.revisionOf(f.b.id, f.bOwner),
      expiresAt: inDays(5), source: { kind: 'direct' } });
    await f.assignments.addReason(f.aOwner, f.a.id, { termId: rejoined, capability: 'studio.read', expectedAuthorityRevision: await rev(),
      expiresAt: inDays(5), source: { kind: 'direct' } });
    await f.installations.end(f.aOwner, f.a.id, { expectedRevision: f.a.revision });
    assert.equal((await f.pool.query("SELECT count(*)::int AS n FROM organization_assignments WHERE installation_id=$1 AND ended_at IS NULL", [f.a.id])).rows[0].n, 0);
    await assert.rejects(f.assignments.list(f.aOwner, f.a.id), fails(404, 'installation_not_found'));
    assert.equal((await f.reasons(f.b.id, termB, 'studio.read')).length, 1);

    // History only ends once and is never deleted; every change is on the installation's stream.
    const any = (await f.pool.query<{ id: string }>('SELECT id FROM organization_assignments WHERE installation_id=$1 LIMIT 1', [f.a.id])).rows[0]!;
    await assert.rejects(f.pool.query("UPDATE organization_assignments SET capability='finance' WHERE id=$1", [any.id]));
    await assert.rejects(f.pool.query('DELETE FROM organization_assignments WHERE id=$1', [any.id]));
    const kinds = new Set((await f.pool.query('SELECT kind FROM authority_events WHERE scope_id=$1', [f.a.id])).rows.map(r => r.kind));
    for (const kind of ['assignment.added', 'assignment.ended', 'installation.ended']) assert.ok(kinds.has(kind), kind);
  } finally { await f.close(); }
});
