import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { AuthenticatedSubject } from '../src/auth.js';
import { ApplicationError } from '../src/applications.js';
import { JobRuleStore } from '../src/job-rules.js';
import { OrganizationUnitStore } from '../src/organization-units.js';
import { UnitAppRuleStore } from '../src/unit-app-rules.js';
import { companyAccessFixture } from './company-access-fixture.js';

const live = { skip: !process.env.TEST_DATABASE_URL };
const refused = (status: number, code: string) => (error: unknown) =>
  error instanceof ApplicationError && error.status === status && error.code === code;

async function fixture() {
  const f = await companyAccessFixture();
  const now = Math.floor(Date.now() / 1000);
  const auth: AuthenticatedSubject = { issuer: 'https://iam.unit-rules.example.test/realms/fixture', subject: randomUUID(), sid: randomUUID(),
    client: 'accesslobby-web', issuedAt: now - 1, expiresAt: now + 300 };
  await f.pool.query('INSERT INTO iam_subject_links(issuer,subject,person_id) VALUES($1,$2,$3)', [auth.issuer, auth.subject, f.aOwner]);
  const units = new OrganizationUnitStore(f.organizations), rules = new UnitAppRuleStore(f.pool), org = f.companyA.id;
  const unit = async (name: string, parentId: string | null = null) => (await units.create(f.aOwner, org, { kind: 'team', name, parentId }, auth)).id;
  const people = (unitId: string, change: string, ...personIds: string[]) => units.changeMembers(f.aOwner, org, unitId, { change, personIds }, auth);
  const closeUnit = async (unitId: string) => {
    const at = (await units.list(f.aOwner, org, auth)).units.find(item => item.id === unitId)!;
    return units.close(f.aOwner, org, unitId, { expectedRevision: at.revision }, auth);
  };
  const give = (unitId: string, capabilities: string[] = ['sales.read'], days = 90) =>
    rules.addToUnit(f.aOwner, org, unitId, { installationId: f.a.id, capabilities, days });
  const term = await f.termOf(f.a.id, f.aOwner), ownerTerm = (await f.installations.currentTerm(f.aOwner, f.a.id, f.aOwner)).termId;
  const sales = async (termId = term) => (await f.reasons(f.a.id, termId, 'sales.read')).length;
  return { ...f, auth, units, rules, org, unit, people, closeUnit, give, term, ownerTerm, sales };
}

test('a whole team gets an app at once, and joining or leaving the team starts or ends exactly that (UNIT-002)', live, async () => {
  const f = await fixture();
  try {
    const team = await f.unit('Kumasi sales'), inner = await f.unit('Vans', team);
    await f.people(team, 'add', f.james);
    const rule = await f.give(team, ['sales.read', 'project.read']);
    assert.equal(rule.appliedTo, 1);
    assert.equal(await f.sales(), 1); assert.equal(await f.sales(f.ownerTerm), 0);
    const reason = (await f.reasons(f.a.id, f.term, 'project.read'))[0]!;
    assert.equal(reason.sourceKind, 'group');
    assert(Math.abs(reason.expiresAt.getTime() - Date.now() - 90 * 86_400_000) < 60_000);
    await assert.rejects(f.give(team), refused(409, 'unit_app_rule_exists'));

    // Joining later gives it; a repeated add and a lead change add nothing.
    await f.people(team, 'add', f.james, f.aOwner);
    await f.people(team, 'set_lead', f.james);
    assert.equal(await f.sales(), 1); assert.equal(await f.sales(f.ownerTerm), 1);
    // A unit inside is not covered.
    await f.people(team, 'remove', f.aOwner); await f.people(inner, 'add', f.aOwner);
    assert.equal(await f.sales(f.ownerTerm), 0);

    // Access given another way survives leaving the team.
    await f.assignments.addReason(f.aOwner, f.a.id, { termId: f.term, capability: 'sales.read', expectedAuthorityRevision: await f.revisionOf(f.a.id, f.aOwner),
      expiresAt: new Date(Date.now() + 86_400_000).toISOString(), source: { kind: 'direct' } });
    await f.people(team, 'remove', f.james);
    assert.deepEqual((await f.reasons(f.a.id, f.term, 'sales.read')).map(r => r.sourceKind), ['direct']);
    assert.equal((await f.reasons(f.a.id, f.term, 'project.read')).length, 0);
    await f.people(team, 'add', f.james);
    assert.equal(await f.sales(), 2);

    // Retiring ends it for everyone, once, and the app can be given again through the same group.
    assert.equal((await f.rules.retireFromUnit(f.aOwner, f.org, team, rule.id)).changed, true);
    assert.equal((await f.rules.retireFromUnit(f.aOwner, f.org, team, rule.id)).changed, false);
    assert.equal(await f.sales(), 1);
    await f.give(team); assert.equal(await f.sales(), 2);
    assert.equal((await f.pool.query('SELECT count(DISTINCT group_id)::int AS n FROM organization_unit_app_rules')).rows[0].n, 1);
    const kinds = (await f.pool.query<{ kind: string }>("SELECT kind FROM authority_events WHERE kind LIKE 'unit_rule.%' ORDER BY revision")).rows;
    assert.deepEqual(kinds.map(r => r.kind), ['unit_rule.added', 'unit_rule.ended', 'unit_rule.added']);
    await assert.rejects(f.pool.query('DELETE FROM organization_unit_app_rules'), (e: { code?: string }) => e.code === '55000');
  } finally { await f.close(); }
});

test('closing the team, leaving the company or ending the app ends what the team gave (UNIT-002)', live, async () => {
  const f = await fixture();
  try {
    const first = await f.unit('First'), second = await f.unit('Second');
    for (const id of [first, second]) { await f.people(id, 'add', f.james); await f.give(id); }
    assert.equal(await f.sales(), 2);
    // Two teams give the same thing; closing one leaves the other's.
    await f.closeUnit(first); assert.equal(await f.sales(), 1);
    await f.organizations.leaveOrRemove(f.james, f.org, f.james);
    assert.equal(await f.sales(), 0);
    const open = () => f.pool.query('SELECT 1 FROM assignment_group_members WHERE ended_at IS NULL').then(r => r.rowCount);
    assert.equal(await open(), 0);
    await f.people(second, 'add', f.aOwner); assert.equal(await f.sales(f.ownerTerm), 1);
    await f.pool.query("UPDATE organization_installations SET state='ended',revision=revision+1,ended_at=now(),ended_by=$2 WHERE id=$1",
      [f.a.id, f.aOwner]);
    assert.equal(await open(), 0);
    const reasons = (await f.pool.query<{ end_reason: string }>('SELECT end_reason FROM organization_unit_app_rules ORDER BY ended_at')).rows;
    assert.deepEqual(reasons.map(r => r.end_reason), ['unit_closed', 'installation_ended']);
    await f.people(second, 'remove', f.aOwner);
    await assert.rejects(f.give(second), refused(404, 'installation_not_found'));
  } finally { await f.close(); }
});

test('only the organization’s owners and administrators give an app to a team, and its group is not changed by hand (UNIT-002)', live, async () => {
  const f = await fixture();
  try {
    const team = await f.unit('Sales');
    // An app group already called "Sales" does not stop a team of the same name.
    await f.assignments.createGroup(f.aOwner, f.a.id, { label: 'sales', expectedInstallationRevision: '2' });
    for (const body of [{}, null, { installationId: f.a.id, capabilities: [], days: 30 }, { installationId: f.a.id, capabilities: ['admin'], days: 30 },
      { installationId: f.a.id, capabilities: ['finance', 'finance'], days: 30 }, { installationId: f.a.id, capabilities: ['finance'], days: 401 },
      { installationId: f.a.id, capabilities: ['finance'], days: 30, extra: 1 }]) {
      await assert.rejects(f.rules.addToUnit(f.aOwner, f.org, team, body), refused(400, 'invalid_unit_app_rule'));
    }
    const body = { installationId: f.a.id, capabilities: ['finance'], days: 30 };
    await assert.rejects(f.rules.addToUnit(f.james, f.org, team, body), refused(404, 'installation_not_found'));
    await assert.rejects(f.rules.addToUnit(f.bOwner, f.org, team, body), refused(404, 'installation_not_found'));
    // Neither another company's installation nor another company's unit can be used.
    await assert.rejects(f.rules.addToUnit(f.aOwner, f.org, team, { ...body, installationId: f.b.id }), refused(404, 'installation_not_found'));
    await assert.rejects(f.rules.addToUnit(f.bOwner, f.companyB.id, team, { ...body, installationId: f.b.id }), refused(404, 'unit_not_found'));
    await assert.rejects(f.rules.addToUnit(f.aOwner, f.companyB.id, team, body), refused(404, 'installation_not_found'));

    const before = await f.rules.listForUnit(f.aOwner, f.org, team);
    assert.deepEqual([before.rules.length, before.available.map(item => item.applicationName)], [0, ['Studio']]);
    const rule = await f.give(team);
    const after = await f.rules.listForUnit(f.aOwner, f.org, team);
    assert.deepEqual([after.rules.map(item => [item.id, item.applicationName, item.days]), after.available], [[[rule.id, 'Studio', 90]], []]);
    for (const other of [f.james, f.bOwner]) {
      await assert.rejects(f.rules.listForUnit(other, f.org, team), refused(404, 'organization_not_found'));
      await assert.rejects(f.rules.retireFromUnit(other, f.org, team, rule.id), refused(404, 'installation_not_found'));
    }
    await assert.rejects(f.rules.retireFromUnit(f.aOwner, f.org, randomUUID(), rule.id), refused(404, 'unit_app_rule_not_found'));

    const groups = (await f.assignments.list(f.aOwner, f.a.id)).groups, group = groups.find(item => item.followsUnit)!;
    assert.deepEqual(groups.map(item => [item.label, item.followsUnit]), [['sales', false], ['Sales (2)', true]]);
    await assert.rejects(f.assignments.changeGroupMember(f.aOwner, f.a.id, group.id, { termId: f.term, expectedGroupRevision: group.revision, operation: 'add' }),
      refused(409, 'group_follows_unit'));
    await f.people(team, 'add', f.james);
    await assert.rejects(f.assignments.addReason(f.aOwner, f.a.id, { termId: f.term, capability: 'finance', expectedAuthorityRevision: await f.revisionOf(f.a.id, f.aOwner),
      expiresAt: new Date(Date.now() + 86_400_000).toISOString(), source: { kind: 'group', groupId: group.id } }), refused(409, 'group_follows_unit'));
    await assert.rejects(new JobRuleStore(f.pool).addRule(f.aOwner, f.a.id, { job: 'Sales', groupId: group.id, capabilities: ['finance'], days: 30 }),
      refused(409, 'group_follows_unit'));
  } finally { await f.close(); }
});

test('giving an app to a team while people join and leave never leaves access behind (UNIT-002)', live, async () => {
  const f = await fixture();
  try {
    const team = await f.unit('Busy');
    await Promise.all([f.give(team), f.people(team, 'add', f.james)]);
    assert.equal(await f.sales(), 1);
    const rule = (await f.rules.listForUnit(f.aOwner, f.org, team)).rules[0]!;
    await Promise.all([f.rules.retireFromUnit(f.aOwner, f.org, team, rule.id), f.people(team, 'remove', f.james)]);
    assert.equal(await f.sales(), 0);
    const twice = await Promise.allSettled([f.give(team), f.give(team)]);
    assert.deepEqual(twice.map(r => r.status).sort(), ['fulfilled', 'rejected']);
  } finally { await f.close(); }
});
