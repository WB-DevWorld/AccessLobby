import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { ApplicationError } from '../src/applications.js';
import { AccessRequestStore } from '../src/access-requests.js';
import { companyAccessFixture } from './company-access-fixture.js';

const live = { skip: !process.env.TEST_DATABASE_URL };
const refused = (status: number, code: string) => (error: unknown) =>
  error instanceof ApplicationError && error.status === status && error.code === code;

test('a member asks, another administrator approves once, and an ordinary direct reason appears (AREQ-001)', live, async () => {
  const f = await companyAccessFixture();
  try {
    const requests = new AccessRequestStore(f.pool);
    const term = await f.termOf(f.a.id, f.aOwner);
    for (const body of [{}, { capability: 'admin', reason: 'Need it', days: 30 }, { capability: 'studio.write', reason: 'x', days: 30 },
      { capability: 'studio.write', reason: 'Need it', days: 0 }, { capability: 'studio.write', reason: 'Need it', days: 30, personId: f.aOwner }]) {
      await assert.rejects(requests.request(f.james, f.a.id, body), refused(400, 'invalid_access_request'));
    }
    // Someone outside the customer, and the wrong installation, learn nothing.
    await assert.rejects(requests.request(f.publisherOwner, f.a.id, { capability: 'studio.write', reason: 'Need it', days: 30 }), refused(404, 'installation_not_found'));
    await assert.rejects(requests.request(f.james, randomUUID(), { capability: 'studio.write', reason: 'Need it', days: 30 }), refused(404, 'installation_not_found'));

    const asked = await requests.request(f.james, f.a.id, { capability: 'studio.write', reason: 'Covering the spring catalogue', days: 30 });
    assert.equal(asked.request.state, 'requested'); assert.equal(asked.request.termId, term);
    await assert.rejects(requests.request(f.james, f.a.id, { capability: 'studio.write', reason: 'Again', days: 30 }), refused(409, 'access_request_pending'));
    assert.equal((await f.reasons(f.a.id, term, 'studio.write')).length, 0, 'Asking grants nothing');

    // James sees only his own; company A's owner sees it and may decide; company B's owner cannot.
    const mine = await requests.listForInstallation(f.james, f.a.id);
    assert.equal(mine.canDecide, false); assert.deepEqual(mine.requests.map(r => r.id), [asked.request.id]);
    await assert.rejects(requests.decide(f.james, f.a.id, asked.request.id, { decision: 'approve' }), refused(404, 'installation_not_found'));
    await assert.rejects(requests.decide(f.bOwner, f.a.id, asked.request.id, { decision: 'approve' }), refused(404, 'installation_not_found'));
    await assert.rejects(requests.decide(f.bOwner, f.b.id, asked.request.id, { decision: 'approve' }), refused(404, 'access_request_not_found'));
    const listed = await requests.listForInstallation(f.aOwner, f.a.id);
    assert.equal(listed.canDecide, true); assert.equal(listed.requests[0]!.reason, 'Covering the spring catalogue');

    const approved = await requests.decide(f.aOwner, f.a.id, asked.request.id, { decision: 'approve', note: 'Until the catalogue ships' });
    assert.equal(approved.request.state, 'approved'); assert.ok(approved.request.assignmentId);
    const reasons = await f.reasons(f.a.id, term, 'studio.write');
    assert.deepEqual(reasons.map(r => [r.id, r.sourceKind]), [[approved.request.assignmentId, 'direct']]);
    const days = (reasons[0]!.expiresAt.getTime() - Date.now()) / 86_400_000;
    assert.ok(days > 29.9 && days <= 30, 'The reason lasts the days asked for');
    await assert.rejects(requests.decide(f.aOwner, f.a.id, asked.request.id, { decision: 'decline' }), refused(409, 'access_request_closed'));
    await assert.rejects(requests.request(f.james, f.a.id, { capability: 'studio.write', reason: 'More', days: 10 }), refused(409, 'capability_already_assigned'));
    // The decision is history: it cannot be rewritten or deleted.
    await assert.rejects(f.pool.query("UPDATE organization_access_requests SET decision_note='changed' WHERE id=$1", [asked.request.id]), (e: { code?: string }) => e.code === '55000');
    await assert.rejects(f.pool.query('DELETE FROM organization_access_requests WHERE id=$1', [asked.request.id]), (e: { code?: string }) => e.code === '55000');
    const events = (await f.pool.query<{ kind: string }>(`SELECT kind FROM authority_events WHERE scope_kind='installation' AND scope_id=$1
      AND kind LIKE 'access_request.%' ORDER BY revision`, [f.a.id])).rows.map(r => r.kind);
    assert.deepEqual(events, ['access_request.requested', 'access_request.approved']);
  } finally { await f.close(); }
});

test('nobody approves their own request; decline, cancel and expiry close it without access (AREQ-001)', live, async () => {
  const f = await companyAccessFixture();
  try {
    const requests = new AccessRequestStore(f.pool);
    // Company A's owner asks in their own company: they cannot approve themselves, so a second administrator is needed.
    const own = await requests.request(f.aOwner, f.a.id, { capability: 'finance', reason: 'Quarter close', days: 5 });
    await assert.rejects(requests.decide(f.aOwner, f.a.id, own.request.id, { decision: 'approve' }), refused(403, 'own_access_request'));
    await f.pool.query("UPDATE organization_memberships SET role='administrator' WHERE organization_id=$1 AND person_id=$2", [f.companyA.id, f.james]);
    const declined = await requests.decide(f.james, f.a.id, own.request.id, { decision: 'decline', note: 'Ask finance' });
    assert.equal(declined.request.state, 'declined'); assert.equal(declined.request.note, 'Ask finance');
    await f.pool.query("UPDATE organization_memberships SET role='member' WHERE organization_id=$1 AND person_id=$2", [f.companyA.id, f.james]);

    const asked = await requests.request(f.james, f.a.id, { capability: 'project.read', reason: 'Joining the project', days: 7 });
    await assert.rejects(requests.cancel(f.aOwner, f.a.id, asked.request.id), refused(404, 'access_request_not_found'));
    assert.equal((await requests.cancel(f.james, f.a.id, asked.request.id)).request.state, 'cancelled');
    assert.equal((await requests.cancel(f.james, f.a.id, asked.request.id)).changed, false);

    // An open request past 14 days reads expired, cannot be approved, and a new one may be made.
    const old = await requests.request(f.james, f.a.id, { capability: 'sales.read', reason: 'Pipeline review', days: 7 });
    await f.pool.query("ALTER TABLE organization_access_requests DISABLE TRIGGER organization_access_requests_guard");
    await f.pool.query("UPDATE organization_access_requests SET requested_at=now()-interval '15 days',expires_at=now()-interval '1 day' WHERE id=$1", [old.request.id]);
    await f.pool.query("ALTER TABLE organization_access_requests ENABLE TRIGGER organization_access_requests_guard");
    assert.equal((await requests.listForInstallation(f.james, f.a.id)).requests.find(r => r.id === old.request.id)!.state, 'expired');
    await assert.rejects(requests.decide(f.aOwner, f.a.id, old.request.id, { decision: 'approve' }), refused(409, 'access_request_closed'));
    const again = await requests.request(f.james, f.a.id, { capability: 'sales.read', reason: 'Pipeline review', days: 7 });
    assert.equal(again.request.state, 'requested');
    // Leaving the company closes the period, so a later approval has nothing to attach to.
    await f.organizations.leaveOrRemove(f.james, f.companyA.id, f.james);
    await assert.rejects(requests.decide(f.aOwner, f.a.id, again.request.id, { decision: 'approve' }), refused(409, 'term_not_current'));
  } finally { await f.close(); }
});
