import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { ApplicationError } from '../src/applications.js';
import { AccessRequestStore } from '../src/access-requests.js';
import { CompanyAppsPage } from '../src/company-apps.js';
import { companyAccessFixture } from './company-access-fixture.js';

const live = { skip: !process.env.TEST_DATABASE_URL };

test('the Apps page read shows managers offers and references, members only their own access and requests', live, async () => {
  const f = await companyAccessFixture();
  try {
    const page = new CompanyAppsPage(f.pool), requests = new AccessRequestStore(f.pool);
    const term = await f.termOf(f.a.id, f.aOwner);
    await f.assignments.addReason(f.aOwner, f.a.id, { termId: term, capability: 'studio.read', expectedAuthorityRevision: await f.revisionOf(f.a.id, f.aOwner),
      expiresAt: new Date(Date.now() + 5 * 86_400_000).toISOString(), source: { kind: 'direct' } });
    await requests.request(f.james, f.a.id, { capability: 'studio.write', reason: 'New catalogue', days: 30 });
    // A second app offers itself to company A and waits.
    const clientId = `other-${randomUUID().slice(0, 8)}`;
    const other = await f.apps.request(f.publisherOwner, { clientId, name: 'Ledger', redirectUri: `https://${clientId}.example.test/callback`,
      logoutUri: `https://${clientId}.example.test/`, visibility: 'hidden', admission: 'grant_required', organizationId: f.publisher.id });
    await f.pool.query("UPDATE applications SET status='active',trust_class='first_party',activated_at=now(),origin_verified_at=now() WHERE id=$1", [other.id]);
    await f.installations.offer(f.publisherOwner, other.id, { customerOrganizationId: f.companyA.id });

    const owner = await page.page(f.aOwner, f.companyA.id);
    assert.equal(owner.canManage, true);
    assert.deepEqual(owner.installations.map(i => [i.applicationName, i.state]), [['Ledger', 'offered'], ['Studio', 'confirmed']]);
    assert.equal(owner.installations[1]!.workspaceBindingRef, 'workspace/a');
    assert.deepEqual(owner.myAccess, [], 'The owner sees only their own access');

    const james = await page.page(f.james, f.companyA.id);
    assert.equal(james.canManage, false);
    assert.deepEqual(james.installations.map(i => [i.applicationName, i.state]), [['Studio', 'confirmed']]);
    assert.equal('workspaceBindingRef' in james.installations[0]!, false);
    assert.deepEqual(james.myAccess.map(a => [a.installationId, a.capability, a.sourceKind]), [[f.a.id, 'studio.read', 'direct']]);
    assert.deepEqual(james.myRequests.map(r => [r.capability, r.state]), [['studio.write', 'requested']]);
    assert.deepEqual(james.myDelegations, []);
    assert.ok(!JSON.stringify(james).includes(f.aOwner), 'No other member appears');

    await assert.rejects(page.page(f.bOwner, f.companyA.id), (e: unknown) => e instanceof ApplicationError && e.status === 404);
  } finally { await f.close(); }
});
