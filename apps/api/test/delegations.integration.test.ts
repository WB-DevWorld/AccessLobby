import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { ApplicationError } from '../src/applications.js';
import { DelegationStore } from '../src/delegations.js';
import { companyAccessFixture } from './company-access-fixture.js';

const live = { skip: !process.env.TEST_DATABASE_URL };
const refused = (status: number, code: string) => (error: unknown) =>
  error instanceof ApplicationError && error.status === status && error.code === code;
const inDays = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();

test('holiday cover: a capability handed on counts only while the giver holds it, and never passes on again (DLG-001)', live, async () => {
  const f = await companyAccessFixture();
  try {
    const delegations = new DelegationStore(f.pool);
    const mia = randomUUID(), outsider = randomUUID();
    await f.pool.query("INSERT INTO persons(id,status) VALUES($1,'active'),($2,'active')", [mia, outsider]);
    await f.pool.query("INSERT INTO organization_memberships(organization_id,person_id,role,status) VALUES($1,$2,'member','active')", [f.companyA.id, mia]);
    await f.pool.query("INSERT INTO organization_memberships(organization_id,person_id,role,status) VALUES($1,$2,'member','active')", [f.companyB.id, outsider]);
    const james = await f.termOf(f.a.id, f.aOwner);
    const miaTerm = (await f.installations.currentTerm(f.aOwner, f.a.id, mia)).termId;
    const own = await f.assignments.addReason(f.aOwner, f.a.id, { termId: james, capability: 'studio.publish',
      expectedAuthorityRevision: await f.revisionOf(f.a.id, f.aOwner), expiresAt: inDays(60), source: { kind: 'direct' } });
    const cover = { delegatePersonId: mia, capability: 'studio.publish', endsAt: inDays(14), note: 'Holiday cover' };

    for (const body of [{}, { ...cover, endsAt: inDays(31) }, { ...cover, capability: 'admin' }, { ...cover, startsAt: inDays(-2) },
      { ...cover, startsAt: inDays(91), endsAt: inDays(95) }, { ...cover, delegatePersonId: f.james }]) {
      await assert.rejects(delegations.delegate(f.james, f.a.id, body), refused(400, 'invalid_delegation'));
    }
    await assert.rejects(delegations.delegate(f.james, f.a.id, { ...cover, delegatePersonId: outsider }), refused(404, 'delegate_not_found'));
    await assert.rejects(delegations.delegate(f.james, f.a.id, { ...cover, capability: 'finance' }), refused(403, 'capability_not_held'));
    await assert.rejects(delegations.delegate(outsider, f.a.id, cover), refused(404, 'installation_not_found'));

    const given = await delegations.delegate(f.james, f.a.id, cover);
    const miaReasons = await f.reasons(f.a.id, miaTerm, 'studio.publish');
    assert.deepEqual(miaReasons.map(r => [r.id, r.sourceKind]), [[given.delegation.id, 'delegated']]);
    // Mia cannot hand it on: a delegated reason is not her own.
    await assert.rejects(delegations.delegate(mia, f.a.id, { ...cover, delegatePersonId: f.aOwner }), refused(403, 'capability_not_held'));
    // Company B's installation sees nothing.
    assert.equal((await f.reasons(f.b.id, miaTerm, 'studio.publish')).length, 0);
    // Who sees it: the giver, the receiver and administrators.
    assert.equal((await delegations.listDelegations(mia, f.a.id)).delegations.length, 1);
    assert.equal((await delegations.listDelegations(f.aOwner, f.a.id)).delegations.length, 1);

    // When James's own reason ends, Mia's cover stops counting at once.
    await f.assignments.endReason(f.aOwner, f.a.id, own.id, { expectedAuthorityRevision: await f.revisionOf(f.a.id, f.aOwner) });
    assert.equal((await f.reasons(f.a.id, miaTerm, 'studio.publish')).length, 0);
    await f.assignments.addReason(f.aOwner, f.a.id, { termId: james, capability: 'studio.publish',
      expectedAuthorityRevision: await f.revisionOf(f.a.id, f.aOwner), expiresAt: inDays(60), source: { kind: 'direct' } });
    assert.equal((await f.reasons(f.a.id, miaTerm, 'studio.publish')).length, 1);

    // A future start counts only from then.
    const later = await delegations.delegate(f.james, f.a.id, { ...cover, delegatePersonId: f.aOwner, startsAt: inDays(5), endsAt: inDays(10) });
    const ownerTerm = (await f.installations.currentTerm(f.aOwner, f.a.id, f.aOwner)).termId;
    assert.equal((await f.reasons(f.a.id, ownerTerm, 'studio.publish')).length, 0);
    // An administrator ends it; the giver withdraws the other; both are kept as history.
    assert.equal((await delegations.endDelegation(f.aOwner, f.a.id, later.delegation.id)).changed, true);
    await assert.rejects(delegations.endDelegation(mia, f.a.id, given.delegation.id), refused(404, 'delegation_not_found'));
    assert.equal((await delegations.endDelegation(f.james, f.a.id, given.delegation.id)).changed, true);
    assert.equal((await f.reasons(f.a.id, miaTerm, 'studio.publish')).length, 0);
    const reasons = (await f.pool.query<{ end_reason: string }>('SELECT end_reason FROM organization_delegations ORDER BY created_at')).rows;
    assert.deepEqual(reasons.map(r => r.end_reason), ['withdrawn', 'ended_by_administrator']);
    await assert.rejects(f.pool.query('DELETE FROM organization_delegations'), (e: { code?: string }) => e.code === '55000');

    // Leaving the company ends delegations given or received.
    const third = await delegations.delegate(f.james, f.a.id, cover);
    await f.organizations.leaveOrRemove(mia, f.companyA.id, mia);
    assert.equal((await f.pool.query<{ end_reason: string }>('SELECT end_reason FROM organization_delegations WHERE id=$1', [third.delegation.id])).rows[0]!.end_reason, 'term_ended');
  } finally { await f.close(); }
});
