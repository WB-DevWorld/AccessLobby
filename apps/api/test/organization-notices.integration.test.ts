import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { AccessRequestStore } from '../src/access-requests.js';
import { ApplicationError } from '../src/applications.js';
import { DelegationStore } from '../src/delegations.js';
import { ExternalParticipantStore } from '../src/external-participants.js';
import { OrganizationNoticeStore } from '../src/organization-notices.js';
import { companyAccessFixture } from './company-access-fixture.js';

const live = { skip: !process.env.TEST_DATABASE_URL };
const refused = (status: number, code: string) => (error: unknown) =>
  error instanceof ApplicationError && error.status === status && error.code === code;
const inDays = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();

test('notices show waiting requests, lent access, ending guests and missing sponsors, each only to who may act (NOTE-001)', live, async () => {
  const f = await companyAccessFixture();
  try {
    const notices = new OrganizationNoticeStore(f.pool), participants = new ExternalParticipantStore(f.pool);
    const requests = new AccessRequestStore(f.pool), delegations = new DelegationStore(f.pool);
    const mia = randomUUID(), admin = randomUUID();
    await f.pool.query("INSERT INTO persons(id,status) VALUES($1,'active'),($2,'active')", [mia, admin]);
    await f.pool.query(`INSERT INTO organization_memberships(organization_id,person_id,role,status) VALUES($1,$2,'member','active'),($1,$3,'administrator','active')`,
      [f.companyA.id, mia, admin]);

    // Outsiders and other companies learn nothing.
    await assert.rejects(notices.notices(f.bOwner, f.companyA.id), refused(404, 'organization_not_found'));
    await assert.rejects(notices.notices(f.aOwner, randomUUID()), refused(404, 'organization_not_found'));
    const empty = await notices.notices(f.james, f.companyA.id);
    assert.deepEqual([empty.manager, empty.lentToMe, empty.myParticipation, empty.waitingRequests, empty.sponsoredEndingSoon, empty.withoutSponsor],
      [false, [], null, [], [], []]);

    // James asks for access; managers see it waiting, James does not see others' requests.
    await requests.request(f.james, f.a.id, { capability: 'studio.write', reason: 'Spring catalogue', days: 30 });
    const owner = await notices.notices(f.aOwner, f.companyA.id);
    assert.equal(owner.manager, true);
    assert.deepEqual(owner.waitingRequests.map(item => [item.installationId, item.waiting]), [[f.a.id, 1]]);
    assert.deepEqual((await notices.notices(f.james, f.companyA.id)).waitingRequests, []);

    // James lends Mia something: Mia sees it, James does not as a receiver.
    const term = await f.termOf(f.a.id, f.aOwner);
    await f.assignments.addReason(f.aOwner, f.a.id, { termId: term, capability: 'studio.publish',
      expectedAuthorityRevision: await f.revisionOf(f.a.id, f.aOwner), expiresAt: inDays(60), source: { kind: 'direct' } });
    await delegations.delegate(f.james, f.a.id, { delegatePersonId: mia, capability: 'studio.publish', endsAt: inDays(7) });
    const miaSees = await notices.notices(mia, f.companyA.id);
    assert.deepEqual(miaSees.lentToMe.map(item => [item.capability, item.lenderPersonId]), [['studio.publish', f.james]]);
    assert.deepEqual((await notices.notices(f.james, f.companyA.id)).lentToMe, []);

    // James becomes a guest sponsored by the administrator, ending in 10 days.
    await participants.setParticipation(f.aOwner, f.companyA.id, f.james, { kind: 'guest', sponsorPersonId: admin, endsAt: inDays(10) });
    assert.equal((await notices.notices(f.james, f.companyA.id)).myParticipation?.kind, 'guest');
    assert.deepEqual((await notices.notices(admin, f.companyA.id)).sponsoredEndingSoon.map(item => item.personId), [f.james]);
    assert.deepEqual((await notices.notices(f.aOwner, f.companyA.id)).sponsoredEndingSoon, [], 'only the sponsor is told it ends');
    const contexts = await f.organizations.list(f.james);
    const listed = contexts.contexts.find(item => item.type === 'organization' && item.id === f.companyA.id) as { participation?: { kind: string } };
    assert.equal(listed.participation?.kind, 'guest');

    // The sponsor stops being an administrator: owners are told the guest has no sponsor.
    await f.pool.query(`UPDATE organization_memberships SET role='member' WHERE organization_id=$1 AND person_id=$2`, [f.companyA.id, admin]);
    assert.deepEqual((await notices.notices(f.aOwner, f.companyA.id)).withoutSponsor.map(item => item.personId), [f.james]);
  } finally { await f.close(); }
});
