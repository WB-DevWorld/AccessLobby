import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { ApplicationError } from '../src/applications.js';
import { ExternalParticipantStore } from '../src/external-participants.js';
import { companyAccessFixture } from './company-access-fixture.js';

const live = { skip: !process.env.TEST_DATABASE_URL };
const refused = (status: number, code: string) => (error: unknown) =>
  error instanceof ApplicationError && error.status === status && error.code === code;
const inDays = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();

test('a guest or supplier has a sponsor and an end date, after which their company access stops counting (GUEST-001)', live, async () => {
  const f = await companyAccessFixture();
  try {
    const participants = new ExternalParticipantStore(f.pool);
    const term = await f.termOf(f.a.id, f.aOwner);
    await f.assignments.addReason(f.aOwner, f.a.id, { termId: term, capability: 'project.read', expectedAuthorityRevision: await f.revisionOf(f.a.id, f.aOwner),
      expiresAt: inDays(200), source: { kind: 'direct' } });
    const guest = { kind: 'guest', sponsorPersonId: f.aOwner, endsAt: inDays(30) };
    for (const body of [{}, { ...guest, endsAt: inDays(400) }, { ...guest, kind: 'visitor' }, { kind: 'supplier', sponsorPersonId: f.aOwner, endsAt: inDays(30) },
      { ...guest, supplierName: 'Acme' }, { kind: 'member', endsAt: inDays(3) }]) {
      await assert.rejects(participants.setParticipation(f.aOwner, f.companyA.id, f.james, body), refused(400, 'invalid_participation'));
    }
    await assert.rejects(participants.setParticipation(f.james, f.companyA.id, f.james, guest), refused(404, 'organization_not_found'));
    await assert.rejects(participants.setParticipation(f.aOwner, f.companyA.id, randomUUID(), guest), refused(404, 'member_not_found'));
    await assert.rejects(participants.setParticipation(f.aOwner, f.companyA.id, f.james, { ...guest, sponsorPersonId: f.bOwner }), refused(409, 'sponsor_not_eligible'));
    await assert.rejects(participants.setParticipation(f.aOwner, f.companyA.id, f.aOwner, { ...guest, sponsorPersonId: f.james }), refused(409, 'participant_has_admin_role'));

    const set = await participants.setParticipation(f.aOwner, f.companyA.id, f.james,
      { kind: 'supplier', supplierName: 'Acme Print Ltd', sponsorPersonId: f.aOwner, endsAt: inDays(30) });
    assert.equal(set.participation!.kind, 'supplier'); assert.equal(set.participation!.supplierName, 'Acme Print Ltd');
    assert.equal((await f.reasons(f.a.id, term, 'project.read')).length, 1, 'Before the end date access counts');
    assert.deepEqual((await participants.listParticipants(f.aOwner, f.companyA.id)).participants.map(p => [p.personId, p.ended]), [[f.james, false]]);

    // Past the end date (moved in the past directly), the reason no longer counts though nothing ended it.
    await f.pool.query('ALTER TABLE organization_external_participants DISABLE TRIGGER organization_external_participants_guard');
    await f.pool.query("UPDATE organization_external_participants SET set_at=now()-interval '31 days',ends_at=now()-interval '1 minute' WHERE term_id=$1 AND ended_at IS NULL", [term]);
    await f.pool.query('ALTER TABLE organization_external_participants ENABLE TRIGGER organization_external_participants_guard');
    assert.equal((await f.reasons(f.a.id, term, 'project.read')).length, 0);
    assert.equal((await f.reasons(f.b.id, await f.termOf(f.b.id, f.bOwner), 'project.read')).length, 0, 'Company B is untouched (it had none)');
    assert.equal((await participants.listParticipants(f.aOwner, f.companyA.id)).participants[0]!.ended, true);

    // Extending, then making them a member again, restores it.
    await participants.setParticipation(f.aOwner, f.companyA.id, f.james, { ...guest, endsAt: inDays(10) });
    assert.equal((await f.reasons(f.a.id, term, 'project.read')).length, 1);
    const member = await participants.setParticipation(f.aOwner, f.companyA.id, f.james, { kind: 'member' });
    assert.equal(member.participation, null);
    assert.equal((await participants.setParticipation(f.aOwner, f.companyA.id, f.james, { kind: 'member' })).changed, false);
    const history = (await f.pool.query<{ end_reason: string }>('SELECT end_reason FROM organization_external_participants WHERE term_id=$1 ORDER BY set_at', [term])).rows;
    assert.deepEqual(history.map(r => r.end_reason), ['changed', 'made_member']);
    await assert.rejects(f.pool.query('DELETE FROM organization_external_participants WHERE term_id=$1', [term]), (e: { code?: string }) => e.code === '55000');
  } finally { await f.close(); }
});
