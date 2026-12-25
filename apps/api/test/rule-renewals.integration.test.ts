import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { AuthenticatedSubject } from '../src/auth.js';
import { ApplicationError } from '../src/applications.js';
import { JobRuleStore } from '../src/job-rules.js';
import { OrganizationUnitStore } from '../src/organization-units.js';
import { RuleRenewalScheduler, RuleRenewalStore } from '../src/rule-renewals.js';
import { UnitAppRuleStore } from '../src/unit-app-rules.js';
import { companyAccessFixture } from './company-access-fixture.js';

const live = { skip: !process.env.TEST_DATABASE_URL };
const refused = (status: number, code: string) => (error: unknown) =>
  error instanceof ApplicationError && error.status === status && error.code === code;
const day = 86_400_000;

test('rules show access that ends soon, renew it by hand or by themselves, and a job change still ends it (RENEW-001)', live, async () => {
  const f = await companyAccessFixture();
  try {
    const jobs = new JobRuleStore(f.pool), renewals = new RuleRenewalStore(f.pool), scheduler = new RuleRenewalScheduler(f.pool);
    const term = await f.termOf(f.a.id, f.aOwner);
    const sales = await f.assignments.createGroup(f.aOwner, f.a.id, { label: 'Sales team', expectedInstallationRevision: '2' });
    const support = await f.assignments.createGroup(f.aOwner, f.a.id, { label: 'Support team', expectedInstallationRevision: '2' });
    await assert.rejects(jobs.addRule(f.aOwner, f.a.id, { job: 'Sales', groupId: sales.id, capabilities: ['sales.read'], days: 5, renews: 'yes' }),
      refused(400, 'invalid_job_rule'));
    await jobs.setJob(f.aOwner, f.companyA.id, f.james, { job: 'Sales' });
    // Two rules for the same job: one renews by itself, one does not.
    const manual = await jobs.addRule(f.aOwner, f.a.id, { job: 'Sales', groupId: sales.id, capabilities: ['sales.read'], days: 5 });
    const automatic = await jobs.addRule(f.aOwner, f.a.id, { job: 'Sales', groupId: support.id, capabilities: ['project.read'], days: 5, renews: true });
    assert.equal(manual.rule.renews, false);
    assert.equal(automatic.rule.renews, true);
    const end = async (capability: string) => new Date((await f.reasons(f.a.id, term, capability))[0]!.expiresAt).getTime();

    // Both end within two weeks, so the list says so.
    const listed = await jobs.listRules(f.aOwner, f.a.id);
    for (const rule of listed.rules) {
      assert.equal(rule.endingSoon, 1);
      assert.ok(rule.firstEnd && Math.abs(new Date(rule.firstEnd).getTime() - (Date.now() + 5 * day)) < 60_000);
    }

    // The scheduler renews only the renewing rule, from the old end, and only once.
    const before = await end('project.read');
    assert.ok(await scheduler.runOnce() >= 1);
    const after = await end('project.read');
    assert.ok(Math.abs(after - (before + 5 * day)) < 5_000, 'renewed from the old end');
    assert.ok(Math.abs(await end('sales.read') - (Date.now() + 5 * day)) < 60_000, 'the manual rule is left alone');
    await scheduler.runOnce();
    assert.equal(await end('project.read'), after, 'not renewed again while more than a week is left');
    const auto = (await f.pool.query<{ renewed_by: string | null; rule_kind: string }>(
      'SELECT renewed_by,rule_kind FROM organization_rule_renewals WHERE rule_id=$1', [automatic.rule.id])).rows;
    assert.deepEqual(auto, [{ renewed_by: null, rule_kind: 'job' }]);

    // By hand: only the rule's managers, and only for this installation's rules.
    await assert.rejects(renewals.renewJobRule(f.james, f.a.id, manual.rule.id), refused(404, 'installation_not_found'));
    await assert.rejects(renewals.renewJobRule(f.aOwner, f.a.id, randomUUID()), refused(404, 'job_rule_not_found'));
    const renewed = await renewals.renewJobRule(f.aOwner, f.a.id, manual.rule.id);
    assert.deepEqual([renewed.renewed, renewed.people, renewed.changed], [1, 1, true]);
    assert.equal((await f.reasons(f.a.id, term, 'sales.read')).length, 1, 'still one current reason');
    assert.equal((await f.pool.query('SELECT 1 FROM organization_rule_renewals WHERE rule_id=$1 AND renewed_by=$2', [manual.rule.id, f.aOwner])).rowCount, 1);

    // A renewed reason is still the rule's: a job change ends it.
    await jobs.setJob(f.aOwner, f.companyA.id, f.james, { job: 'Finance' });
    assert.equal((await f.reasons(f.a.id, term, 'sales.read')).length, 0);
    assert.equal((await f.reasons(f.a.id, term, 'project.read')).length, 0);
    assert.equal((await renewals.renewJobRule(f.aOwner, f.a.id, manual.rule.id)).changed, false);

    // Renewals are history.
    await assert.rejects(f.pool.query('DELETE FROM organization_rule_renewals'), (e: { code?: string }) => e.code === '55000');
  } finally { await f.close(); }
});

test('a team rule renews by hand or by itself, and the list counts who ends soon (RENEW-001)', live, async () => {
  const f = await companyAccessFixture();
  try {
    const now = Math.floor(Date.now() / 1000);
    const auth: AuthenticatedSubject = { issuer: 'https://iam.rule-renewals.example.test/realms/fixture', subject: randomUUID(), sid: randomUUID(),
      client: 'accesslobby-web', issuedAt: now - 1, expiresAt: now + 300 };
    await f.pool.query('INSERT INTO iam_subject_links(issuer,subject,person_id) VALUES($1,$2,$3)', [auth.issuer, auth.subject, f.aOwner]);
    const units = new OrganizationUnitStore(f.organizations), rules = new UnitAppRuleStore(f.pool), renewals = new RuleRenewalStore(f.pool);
    const term = await f.termOf(f.a.id, f.aOwner);
    const team = (await units.create(f.aOwner, f.companyA.id, { kind: 'team', name: 'Accra sales', parentId: null }, auth)).id;
    await units.changeMembers(f.aOwner, f.companyA.id, team, { change: 'add', personIds: [f.james] }, auth);
    await assert.rejects(rules.addToUnit(f.aOwner, f.companyA.id, team, { installationId: f.a.id, capabilities: ['sales.read'], days: 5, renews: 1 }),
      refused(400, 'invalid_unit_app_rule'));
    const rule = await rules.addToUnit(f.aOwner, f.companyA.id, team, { installationId: f.a.id, capabilities: ['sales.read'], days: 5, renews: true });
    const listed = (await rules.listForUnit(f.aOwner, f.companyA.id, team)).rules[0]!;
    assert.deepEqual([listed.renews, listed.endingSoon], [true, 1]);
    const before = new Date((await f.reasons(f.a.id, term, 'sales.read'))[0]!.expiresAt).getTime();
    await new RuleRenewalScheduler(f.pool).runOnce();
    const after = new Date((await f.reasons(f.a.id, term, 'sales.read'))[0]!.expiresAt).getTime();
    assert.ok(Math.abs(after - (before + 5 * day)) < 5_000);
    assert.equal(new Date((await rules.listForUnit(f.aOwner, f.companyA.id, team)).rules[0]!.firstEnd!).getTime(), after);
    // By hand nothing is shortened: the end is already later than five days from now.
    assert.equal((await renewals.renewUnitRule(f.aOwner, f.companyA.id, team, rule.id)).changed, false);
    await assert.rejects(renewals.renewUnitRule(f.james, f.companyA.id, team, rule.id), refused(404, 'installation_not_found'));
    // Leaving the team still ends it.
    await units.changeMembers(f.aOwner, f.companyA.id, team, { change: 'remove', personIds: [f.james] }, auth);
    assert.equal((await f.reasons(f.a.id, term, 'sales.read')).length, 0);
  } finally { await f.close(); }
});
