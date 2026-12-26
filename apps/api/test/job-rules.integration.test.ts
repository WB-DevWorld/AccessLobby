import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { ApplicationError } from '../src/applications.js';
import { JobRuleStore } from '../src/job-rules.js';
import { companyAccessFixture } from './company-access-fixture.js';

const live = { skip: !process.env.TEST_DATABASE_URL };
const refused = (status: number, code: string) => (error: unknown) =>
  error instanceof ApplicationError && error.status === status && error.code === code;

test('a job rule gives everyone with that job a group stay and reasons, and a job change takes exactly them away (JOB-001)', live, async () => {
  const f = await companyAccessFixture();
  try {
    const jobs = new JobRuleStore(f.pool);
    const term = await f.termOf(f.a.id, f.aOwner);
    const sales = await f.assignments.createGroup(f.aOwner, f.a.id, { label: 'Sales team', expectedInstallationRevision: '2' });
    for (const body of [{}, { job: 'Sales', groupId: sales.id, capabilities: [], days: 30 }, { job: 'Sales', groupId: sales.id, capabilities: ['admin'], days: 30 },
      { job: 'S', groupId: sales.id, capabilities: ['sales.read'], days: 30 }, { job: 'Sales', groupId: sales.id, capabilities: ['sales.read', 'sales.read'], days: 30 }]) {
      await assert.rejects(jobs.addRule(f.aOwner, f.a.id, body), refused(400, 'invalid_job_rule'));
    }
    await assert.rejects(jobs.addRule(f.aOwner, f.a.id, { job: 'Sales', groupId: randomUUID(), capabilities: ['sales.read'], days: 30 }), refused(404, 'group_not_found'));
    await assert.rejects(jobs.addRule(f.james, f.a.id, { job: 'Sales', groupId: sales.id, capabilities: ['sales.read'], days: 30 }), refused(404, 'installation_not_found'));
    await assert.rejects(jobs.setJob(f.james, f.companyA.id, f.james, { job: 'Sales' }), refused(404, 'organization_not_found'));
    await assert.rejects(jobs.setJob(f.bOwner, f.companyA.id, f.james, { job: 'Sales' }), refused(404, 'organization_not_found'));

    // The job first, the rule after: the rule applies at once.
    assert.equal((await jobs.setJob(f.aOwner, f.companyA.id, f.james, { job: '  Sales ' })).job, 'Sales');
    const rule = await jobs.addRule(f.aOwner, f.a.id, { job: 'sales', groupId: sales.id, capabilities: ['sales.read', 'project.read'], days: 365 });
    assert.equal(rule.appliedTo, 1);
    assert.equal((await f.reasons(f.a.id, term, 'sales.read'))[0]!.sourceKind, 'group');
    assert.equal((await f.reasons(f.a.id, term, 'project.read')).length, 1);
    await assert.rejects(jobs.addRule(f.aOwner, f.a.id, { job: 'Sales', groupId: sales.id, capabilities: ['finance'], days: 30 }), refused(409, 'job_rule_exists'));
    assert.equal((await jobs.setJob(f.aOwner, f.companyA.id, f.james, { job: 'Sales' })).changed, false);
    // A hand-made reason in the same installation is not the rule's and stays through a job change.
    await f.assignments.addReason(f.aOwner, f.a.id, { termId: term, capability: 'studio.read', expectedAuthorityRevision: await f.revisionOf(f.a.id, f.aOwner),
      expiresAt: new Date(Date.now() + 86_400_000).toISOString(), source: { kind: 'direct' } });

    // Company B's rules never see company A's jobs.
    assert.equal((await f.pool.query('SELECT count(*)::int AS n FROM organization_job_rule_effects WHERE term_id<>$1', [term])).rows[0].n, 0);

    // Moving to Finance ends the Sales stay and reasons, and nothing else.
    await jobs.setJob(f.aOwner, f.companyA.id, f.james, { job: 'Finance' });
    assert.equal((await f.reasons(f.a.id, term, 'sales.read')).length, 0);
    assert.equal((await f.reasons(f.a.id, term, 'project.read')).length, 0);
    assert.equal((await f.reasons(f.a.id, term, 'studio.read')).length, 1);
    // Back to Sales: the rule applies again with fresh rows.
    await jobs.setJob(f.aOwner, f.companyA.id, f.james, { job: 'Sales' });
    assert.equal((await f.reasons(f.a.id, term, 'sales.read')).length, 1);
    assert.deepEqual((await jobs.listJobs(f.aOwner, f.companyA.id)).jobs.map(j => [j.personId, j.job]), [[f.james, 'Sales']]);
    await assert.rejects(jobs.listJobs(f.james, f.companyA.id), refused(404, 'organization_not_found'));
    const listed = await jobs.listRules(f.aOwner, f.a.id);
    assert.deepEqual(listed.rules.map(r => [r.job, r.members]), [['sales', 1]]);

    // Retiring the rule ends what it added.
    assert.equal((await jobs.retireRule(f.aOwner, f.a.id, rule.rule.id)).changed, true);
    assert.equal((await f.reasons(f.a.id, term, 'sales.read')).length, 0);
    assert.equal((await jobs.retireRule(f.aOwner, f.a.id, rule.rule.id)).changed, false);
    // A job changed after the list was read is not overwritten, whether it was changed, cleared or set again.
    const seen = (await jobs.listJobs(f.aOwner, f.companyA.id)).asOf;
    for (const seenAt of ['yesterday', null, 5]) await assert.rejects(jobs.setJob(f.aOwner, f.companyA.id, f.james, { job: 'Tester', seenAt }), refused(400, 'invalid_member_job'));
    await new Promise(done => setTimeout(done, 5));
    assert.equal((await jobs.setJob(f.aOwner, f.companyA.id, f.james, { job: 'Coordinator', seenAt: seen })).changed, true);
    await assert.rejects(jobs.setJob(f.aOwner, f.companyA.id, f.james, { job: 'Tester', seenAt: seen }), refused(409, 'stale_member_job'));
    await assert.rejects(jobs.setJob(f.aOwner, f.companyA.id, f.james, { job: null, seenAt: seen }), refused(409, 'stale_member_job'));
    assert.deepEqual((await jobs.listJobs(f.aOwner, f.companyA.id)).jobs.map(j => j.job), ['Coordinator']);
    assert.equal((await jobs.setJob(f.aOwner, f.companyA.id, f.james, { job: 'Coordinator', seenAt: seen })).changed, false, 'the same job is already saved');
    const again = (await jobs.listJobs(f.aOwner, f.companyA.id)).asOf;
    await new Promise(done => setTimeout(done, 5));
    await jobs.setJob(f.aOwner, f.companyA.id, f.james, { job: null, seenAt: again });
    await assert.rejects(jobs.setJob(f.aOwner, f.companyA.id, f.james, { job: 'Tester', seenAt: again }), refused(409, 'stale_member_job'));
    await jobs.setJob(f.aOwner, f.companyA.id, f.james, { job: 'Sales' });
    // Leaving the company ends the job with the period.
    await jobs.setJob(f.aOwner, f.companyA.id, f.james, { job: null });
    await jobs.setJob(f.aOwner, f.companyA.id, f.james, { job: 'Support' });
    await f.organizations.leaveOrRemove(f.james, f.companyA.id, f.james);
    const ended = (await f.pool.query<{ end_reason: string }>('SELECT end_reason FROM organization_member_jobs WHERE term_id=$1 ORDER BY started_at', [term])).rows;
    assert.deepEqual(ended.map(r => r.end_reason), ['changed', 'changed', 'changed', 'cleared', 'cleared', 'term_ended']);
    await assert.rejects(f.pool.query('DELETE FROM organization_member_jobs WHERE term_id=$1', [term]), (e: { code?: string }) => e.code === '55000');
    const kinds = (await f.pool.query<{ kind: string }>(`SELECT kind FROM authority_events WHERE scope_id=$1 AND kind LIKE 'member_job.%' ORDER BY revision`,
      [f.companyA.id])).rows.map(r => r.kind);
    assert.equal(kinds.filter(k => k === 'member_job.started').length, 6);
  } finally { await f.close(); }
});
