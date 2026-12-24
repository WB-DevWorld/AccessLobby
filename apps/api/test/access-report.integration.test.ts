import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { ApplicationError } from '../src/applications.js';
import { AccessReportStore, accessReportCsv } from '../src/access-report.js';
import { DelegationStore } from '../src/delegations.js';
import { ExternalParticipantStore } from '../src/external-participants.js';
import { JobRuleStore } from '../src/job-rules.js';
import { companyAccessFixture } from './company-access-fixture.js';

const live = { skip: !process.env.TEST_DATABASE_URL };
const refused = (status: number, code: string) => (error: unknown) =>
  error instanceof ApplicationError && error.status === status && error.code === code;
const inDays = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();

test('the organization access report lists who holds what now and why, for owners and administrators only (RPT-001)', live, async () => {
  const f = await companyAccessFixture();
  try {
    const report = new AccessReportStore(f.pool);
    const mia = randomUUID();
    await f.pool.query("INSERT INTO persons(id,status) VALUES($1,'active')", [mia]);
    await f.pool.query("INSERT INTO organization_memberships(organization_id,person_id,role,status) VALUES($1,$2,'member','active')", [f.companyA.id, mia]);
    const james = await f.termOf(f.a.id, f.aOwner);
    await f.assignments.addReason(f.aOwner, f.a.id, { termId: james, capability: 'studio.publish',
      expectedAuthorityRevision: await f.revisionOf(f.a.id, f.aOwner), expiresAt: inDays(60), source: { kind: 'direct' } });
    await new JobRuleStore(f.pool).setJob(f.aOwner, f.companyA.id, f.james, { job: 'Sales' });
    await new ExternalParticipantStore(f.pool).setParticipation(f.aOwner, f.companyA.id, f.james,
      { kind: 'supplier', supplierName: '=Acme Print, Ltd', sponsorPersonId: f.aOwner, endsAt: inDays(30) });
    await new DelegationStore(f.pool).delegate(f.james, f.a.id, { delegatePersonId: mia, capability: 'studio.publish', endsAt: inDays(14), note: 'Cover' });
    // Company B's reasons never show in Company A's report.
    await f.assignments.addReason(f.bOwner, f.b.id, { termId: await f.termOf(f.b.id, f.bOwner), capability: 'finance',
      expectedAuthorityRevision: await f.revisionOf(f.b.id, f.bOwner), expiresAt: inDays(60), source: { kind: 'direct' } });

    await assert.rejects(report.report(f.james, f.companyA.id), refused(404, 'organization_not_found'));
    await assert.rejects(report.report(f.bOwner, f.companyA.id), refused(404, 'organization_not_found'));
    await assert.rejects(report.report(f.aOwner, 'not-an-id'), refused(404, 'organization_not_found'));
    const result = await report.report(f.aOwner, f.companyA.id);
    assert.equal(result.organizationName, 'Company A'); assert.equal(result.truncated, false);
    assert.deepEqual(result.apps.map(a => [a.applicationName, a.people]), [['Studio', 1]]);
    assert.deepEqual(result.rows.map(r => [r.personId === f.james ? 'james' : r.personId === mia ? 'mia' : r.personId, r.capability, r.sourceKind, r.job,
      r.participant?.kind ?? null]).sort(), [['james', 'studio.publish', 'direct', 'Sales', 'supplier'], ['mia', 'studio.publish', 'delegated', null, null]]);

    const csv = accessReportCsv(result);
    assert.ok(csv.startsWith('application,person_id,role,job,'));
    assert.ok(csv.includes('"\'=Acme Print, Ltd"'), 'A value a spreadsheet could run is quoted and made plain');
    assert.equal(csv.trim().split('\r\n').length, 3);

  } finally { await f.close(); }
});
