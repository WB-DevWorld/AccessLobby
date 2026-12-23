import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { openIsolatedDatabase } from './isolated-database.js';
import type { AuthenticatedSubject } from '../src/auth.js';
import { OrganizationError, OrganizationStore } from '../src/organizations.js';
import { OrganizationUnitStore, unitDepthLimit, unitLimit } from '../src/organization-units.js';

const denied = (status: number, code: string) => (error: unknown) =>
  error instanceof OrganizationError && error.status === status && error.code === code;
const uuid = (prefix: string, i: number) => `${prefix}-0000-4000-8000-${String(i).padStart(12, '0')}`;

async function fixture() {
  const f = await openIsolatedDatabase();
  const owner = uuid('a0000000', 1), admin = uuid('a0000000', 2), member = uuid('10000000', 1), outside = uuid('b0000000', 1);
  const members = Array.from({ length: 30 }, (_, i) => uuid('10000000', i + 1));
  await f.pool.query("INSERT INTO persons(id,status) SELECT unnest($1::uuid[]),'active'", [[owner, admin, outside, ...members]]);
  const auth: Record<string, AuthenticatedSubject> = {};
  for (const personId of [owner, admin, member, outside]) {
    const value = { issuer: 'https://iam.units.example.test/realms/fixture', subject: randomUUID(), sid: randomUUID(),
      client: 'accesslobby-web', issuedAt: Math.floor(Date.now() / 1000) - 1, expiresAt: Math.floor(Date.now() / 1000) + 300 };
    await f.pool.query('INSERT INTO iam_subject_links(issuer,subject,person_id) VALUES($1,$2,$3)', [value.issuer, value.subject, personId]);
    auth[personId] = value;
  }
  const organizations = new OrganizationStore(f.pool), units = new OrganizationUnitStore(organizations);
  const org = (await organizations.create(owner, 'Harbour Foods')).id, other = (await organizations.create(outside, 'Another company')).id;
  await f.pool.query("INSERT INTO organization_memberships(organization_id,person_id,role,status) SELECT $1::uuid,unnest($2::uuid[]),'member','active'", [org, members]);
  await f.pool.query("INSERT INTO organization_memberships(organization_id,person_id,role,status) VALUES($1,$2,'administrator','active')", [org, admin]);
  const add = async (kind: string, name: string, parentId: string | null = null) =>
    (await units.create(owner, org, { kind, name, parentId }, auth[owner])).id;
  return { ...f, owner, admin, member, outside, members, auth, organizations, units, org, other, add };
}

test('owners and administrators arrange branches, departments and teams; members only see them (UNIT-001)', async () => {
  const f = await fixture(); try {
    const accra = await f.add('branch', 'Accra'), sales = await f.add('department', 'Sales', accra);
    const team = (await f.units.create(f.admin, f.org, { kind: 'team', name: '  Van team  ', parentId: sales }, f.auth[f.admin])).id;
    const seen = await f.units.list(f.member, f.org, f.auth[f.member]);
    assert.equal(seen.organization.name, 'Harbour Foods'); assert.equal(seen.viewerRole, 'member');
    assert.deepEqual(seen.units.map(u => [u.name, u.kind, u.parentId, u.memberCount]),
      [['Accra', 'branch', null, 0], ['Sales', 'department', accra, 0], ['Van team', 'team', sales, 0]]);

    const body = { kind: 'team', name: 'Another', parentId: null };
    await assert.rejects(f.units.create(f.member, f.org, body, f.auth[f.member]), denied(403, 'membership_permission_denied'));
    await assert.rejects(f.units.create(f.outside, f.org, body, f.auth[f.outside]), denied(404, 'organization_not_found'));
    await assert.rejects(f.units.list(f.outside, f.org, f.auth[f.outside]), denied(404, 'organization_not_found'));
    await assert.rejects(f.units.create(f.owner, f.org, body), denied(401, 'session_ended'));
    await assert.rejects(f.units.create(f.owner, f.org, body, { ...f.auth[f.owner]!, client: 'a-peer' }), denied(403, 'first_party_only'));

    // Another organization's unit can be neither read, changed nor used as a place.
    const foreign = (await f.units.create(f.outside, f.other, { kind: 'branch', name: 'Elsewhere', parentId: null }, f.auth[f.outside])).id;
    await assert.rejects(f.units.create(f.owner, f.org, { ...body, parentId: foreign }, f.auth[f.owner]), denied(409, 'unit_parent_not_found'));
    await assert.rejects(f.units.people(f.owner, f.org, foreign, {}, f.auth[f.owner]), denied(404, 'unit_not_found'));
    await assert.rejects(f.units.close(f.owner, f.org, foreign, { expectedRevision: '1' }, f.auth[f.owner]), denied(404, 'unit_not_found'));

    for (const bad of [{}, { ...body, extra: 1 }, { ...body, kind: 'squad' }, { ...body, parentId: 'x' }, []]) {
      await assert.rejects(f.units.create(f.owner, f.org, bad, f.auth[f.owner]), denied(400, 'invalid_unit'));
    }
    for (const name of ['A', ' ', 'x'.repeat(81), 'a\u202eb', 7]) {
      await assert.rejects(f.units.create(f.owner, f.org, { ...body, name }, f.auth[f.owner]), denied(400, 'invalid_unit_name'));
    }
    // The same name is refused in the same place only.
    await assert.rejects(f.units.create(f.owner, f.org, { kind: 'team', name: 'van TEAM', parentId: sales }, f.auth[f.owner]), denied(409, 'unit_name_taken'));
    await f.add('team', 'Van team', accra);
    assert(team);
  } finally { await f.close(); }
});

test('units keep a sound shape: kinds, loops, depth, stale pages and closing', async () => {
  const f = await fixture(); try {
    const a = f.auth[f.owner];
    const accra = await f.add('branch', 'Accra'), tema = await f.add('branch', 'Tema', accra), sales = await f.add('department', 'Sales', tema),
      team = await f.add('team', 'Vans', sales);
    await assert.rejects(f.add('branch', 'Under a team', team), denied(409, 'unit_kind_not_allowed_here'));
    await assert.rejects(f.add('department', 'Under a team', team), denied(409, 'unit_kind_not_allowed_here'));
    await assert.rejects(f.units.update(f.owner, f.org, accra, { name: 'Accra', parentId: tema, expectedRevision: '1' }, a), denied(409, 'unit_inside_itself'));
    await assert.rejects(f.units.update(f.owner, f.org, accra, { name: 'Accra', parentId: accra, expectedRevision: '1' }, a), denied(409, 'unit_inside_itself'));
    // Exactly the limit fits; moving a tall branch deeper is counted with what is inside it.
    let deepest = team;
    for (let level = 5; level <= unitDepthLimit; level++) deepest = await f.add('team', `Level ${level}`, deepest);
    await assert.rejects(f.add('team', 'Too deep', deepest), denied(409, 'unit_too_deep'));
    const top = await f.add('branch', 'Ghana');
    await assert.rejects(f.units.update(f.owner, f.org, accra, { name: 'Accra', parentId: top, expectedRevision: '1' }, a), denied(409, 'unit_too_deep'));

    const moved = await f.units.update(f.owner, f.org, sales, { name: 'Sales and vans', parentId: top, expectedRevision: '1' }, a);
    assert.deepEqual([moved.revision, moved.changed], ['2', true]);
    // Sending the same form again changes nothing; a different change from an old page is refused.
    assert.equal((await f.units.update(f.owner, f.org, sales, { name: 'Sales and vans', parentId: top, expectedRevision: '1' }, a)).changed, false);
    await assert.rejects(f.units.update(f.owner, f.org, sales, { name: 'Marketing', parentId: top, expectedRevision: '1' }, a), denied(409, 'stale_unit'));

    await assert.rejects(f.units.close(f.owner, f.org, sales, { expectedRevision: '1' }, a), denied(409, 'stale_unit'));
    await assert.rejects(f.units.close(f.owner, f.org, sales, { expectedRevision: '2' }, a), denied(409, 'unit_has_units'));
    await f.units.changeMembers(f.owner, f.org, deepest, { change: 'add', personIds: [f.member] }, a);
    await f.units.close(f.owner, f.org, deepest, { expectedRevision: '1' }, a);
    assert.equal((await f.pool.query('SELECT end_reason FROM organization_unit_members WHERE unit_id=$1', [deepest])).rows[0].end_reason, 'unit_closed');
    assert(!(await f.units.list(f.owner, f.org, a)).units.some(u => u.id === deepest));
    await assert.rejects(f.units.close(f.owner, f.org, deepest, { expectedRevision: '2' }, a), denied(404, 'unit_not_found'));
    // A closed unit frees its name.
    const parentOfDeepest = (await f.pool.query('SELECT parent_id FROM organization_units WHERE id=$1', [deepest])).rows[0].parent_id;
    await f.add('team', `Level ${unitDepthLimit}`, parentOfDeepest);
    const events = (await f.pool.query('SELECT action,name FROM organization_unit_events WHERE unit_id=$1 ORDER BY occurred_at,action', [sales])).rows;
    assert.deepEqual(events.map(e => e.action).sort(), ['unit.created', 'unit.moved', 'unit.renamed']);
    assert(events.some(e => e.name === 'Sales') && events.some(e => e.name === 'Sales and vans'));
  } finally { await f.close(); }
});

test('people are added, led and removed in one step, and leaving the organization ends every unit stay', async () => {
  const f = await fixture(); try {
    const a = f.auth[f.owner], unit = await f.add('team', 'Kitchen'), second = await f.add('team', 'Drivers');
    const change = (what: string, personIds: string[], id = unit) => f.units.changeMembers(f.owner, f.org, id, { change: what, personIds }, a);
    const candidates = await f.units.people(f.owner, f.org, unit, { list: 'candidates' }, a);
    assert.equal(candidates.people.length, 25); assert.equal(candidates.nextCursor, f.members[24]);
    assert.equal((await change('add', f.members.slice(0, 25))).changed, 25);
    assert.equal((await change('add', f.members.slice(24, 27))).changed, 2, 'someone already in the unit is left as they are');
    // One person who is not a member stops the whole change.
    await assert.rejects(change('add', [f.members[28]!, f.outside]), denied(409, 'unit_person_not_member'));
    const first = await f.units.people(f.member, f.org, unit, {}, f.auth[f.member]);
    assert.equal(first.people.length, 25);
    const rest = await f.units.people(f.member, f.org, unit, { after: first.nextCursor! }, f.auth[f.member]);
    assert.deepEqual(rest.people.map(p => p.personId), f.members.slice(25, 27)); assert.equal(rest.nextCursor, null);
    await assert.rejects(f.units.people(f.member, f.org, unit, { list: 'candidates' }, f.auth[f.member]), denied(403, 'membership_permission_denied'));
    assert.deepEqual((await f.units.people(f.owner, f.org, unit, { list: 'candidates', personIdPrefix: 'A000' }, a)).people.map(p => p.personId), [f.owner, f.admin]);
    for (const query of [{ list: 'all' }, { after: 'x' }, { personIdPrefix: '%' }, { personIdPrefix: '1000000-' }, { page: '2' }]) {
      await assert.rejects(f.units.people(f.owner, f.org, unit, query, a), denied(400, 'invalid_unit_query'));
    }

    assert.equal((await change('set_lead', [f.member])).changed, 1);
    assert.equal((await change('set_lead', [f.member])).changed, 0);
    await assert.rejects(change('set_lead', [f.admin]), denied(409, 'person_not_in_unit'));
    const listed = (await f.units.list(f.member, f.org, f.auth[f.member])).units.find(u => u.id === unit)!;
    assert.deepEqual([listed.memberCount, listed.viewerIsMember, listed.viewerIsLead], [27, true, true]);
    // Leading a unit gives no authority.
    await assert.rejects(f.units.changeMembers(f.member, f.org, unit, { change: 'remove', personIds: [f.members[1]] }, f.auth[f.member]),
      denied(403, 'membership_permission_denied'));
    assert.equal((await change('remove', [f.members[1]!])).changed, 1);
    assert.equal((await change('remove', [f.members[1]!])).changed, 0);
    for (const bad of [{ change: 'add', personIds: [] }, { change: 'add', personIds: [f.member, f.member.toUpperCase()] }, { change: 'x', personIds: [f.member] },
      { change: 'add', personIds: Array.from({ length: 26 }, () => randomUUID()) }, { change: ['add'], personIds: [f.member] }]) {
      await assert.rejects(f.units.changeMembers(f.owner, f.org, unit, bad, a), denied(400, 'invalid_unit_members'));
    }

    await change('add', [f.member], second);
    await f.organizations.leaveOrRemove(f.owner, f.org, f.member, a);
    const stays = (await f.pool.query('SELECT end_reason FROM organization_unit_members WHERE person_id=$1', [f.member])).rows;
    assert.deepEqual(stays.map(s => s.end_reason), ['membership_ended', 'membership_ended']);
    await f.pool.query("UPDATE organization_memberships SET status='active',ended_at=NULL WHERE organization_id=$1 AND person_id=$2", [f.org, f.member]);
    assert(!(await f.units.list(f.member, f.org, f.auth[f.member])).units.some(u => u.viewerIsMember), 'rejoining restores no unit');
  } finally { await f.close(); }
});

test('two managers cannot make a loop at the same time, and history cannot be rewritten', async () => {
  const f = await fixture(); try {
    const one = await f.add('branch', 'One'), two = await f.add('branch', 'Two');
    const results = await Promise.allSettled([
      f.units.update(f.owner, f.org, one, { name: 'One', parentId: two, expectedRevision: '1' }, f.auth[f.owner]),
      f.units.update(f.admin, f.org, two, { name: 'Two', parentId: one, expectedRevision: '1' }, f.auth[f.admin])]);
    assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
    assert(denied(409, 'unit_inside_itself')((results.find(r => r.status === 'rejected') as PromiseRejectedResult).reason));

    await f.units.changeMembers(f.owner, f.org, one, { change: 'add', personIds: [f.member] }, f.auth[f.owner]);
    for (const sql of ['DELETE FROM organization_units', 'DELETE FROM organization_unit_members', "UPDATE organization_units SET kind='team',revision=revision+1",
      'UPDATE organization_unit_members SET started_at=now()', "UPDATE organization_unit_events SET name='x'", 'DELETE FROM organization_unit_events']) {
      await assert.rejects(f.pool.query(sql), (error: { code?: string }) => error.code === '55000' || error.code === '42501');
    }
    await f.pool.query(`INSERT INTO organization_units(id,organization_id,kind,name,created_by)
      SELECT gen_random_uuid(),$1,'team','Filler '||n,$2 FROM generate_series(1,$3) n`, [f.org, f.owner, unitLimit - 2]);
    await assert.rejects(f.add('team', 'One too many'), denied(409, 'too_many_units'));
  } finally { await f.close(); }
});
