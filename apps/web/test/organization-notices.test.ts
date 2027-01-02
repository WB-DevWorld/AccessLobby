import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadOrganizationNotices, noticeCount, organizationNoticesContract, parseOrganizationNotices } from '../lib/organization-notices';

const org = '22222222-2222-4222-8222-222222222222', person = '44444444-4444-4444-8444-444444444444', inst = '55555555-5555-4555-8555-555555555555';
const at = '2027-01-02T00:00:00.000Z';
const full = { contract: organizationNoticesContract, organizationId: org, manager: true,
  lentToMe: [{ id: person, installationId: inst, applicationName: 'Studio', capability: 'studio.read', lenderPersonId: person, startsAt: at, endsAt: at }],
  myParticipation: null, waitingRequests: [{ installationId: inst, applicationName: 'Studio', waiting: 2, oldestAt: at }],
  sponsoredEndingSoon: [{ personId: person, kind: 'supplier', supplierName: 'Acme', endsAt: at }], withoutSponsor: [{ personId: person, kind: 'guest', endsAt: at }],
  managers: { missing: 1, dueAt: at, appsPaused: false, oneOwner: true }, secondOwner: { owners: 1, dueAt: at }, leavingSoon: [{ personId: person, leavesFrom: at }] };

test('notices are bound to their contract and organization, and a member never sees managers\' notices (NOTE-001)', async () => {
  const parsed = parseOrganizationNotices(full, org)!;
  assert.equal(noticeCount(parsed), 7);
  assert.equal(parsed.sponsoredEndingSoon[0]!.supplierName, 'Acme');
  for (const bad of [{ ...full, contract: 'x' }, { ...full, organizationId: inst }, { ...full, manager: false },
    { ...full, waitingRequests: [{ ...full.waitingRequests[0], waiting: 0 }] }, { ...full, withoutSponsor: [{ personId: person, kind: 'guest', supplierName: 'X', endsAt: at }] },
    { ...full, lentToMe: [{ ...full.lentToMe[0], capability: 'admin' }] }, { ...full, myParticipation: { kind: 'visitor', endsAt: at } }, { ...full, lentToMe: null },
    { ...full, secondOwner: undefined }, { ...full, secondOwner: { owners: 2, dueAt: at } }, { ...full, secondOwner: { owners: 1, dueAt: null } },
    { ...full, managers: undefined }, { ...full, managers: { ...full.managers, missing: -1 } }, { ...full, leavingSoon: [{ personId: person }] }]) {
    assert.equal(parseOrganizationNotices(bad, org), null);
  }
  const member = { ...full, manager: false, waitingRequests: [], sponsoredEndingSoon: [], withoutSponsor: [], managers: null, secondOwner: null, leavingSoon: [], myParticipation: { kind: 'guest', endsAt: at } };
  assert.equal(parseOrganizationNotices(member, org)?.myParticipation?.kind, 'guest');
  const respond = (status: number, body: unknown) => async () => new Response(JSON.stringify(body), { status });
  assert.equal((await loadOrganizationNotices(org, respond(200, full))).state, 'ready');
  assert.equal((await loadOrganizationNotices(org, respond(401, {}))).state, 'signed-out');
  assert.equal((await loadOrganizationNotices(org, respond(500, {}))).state, 'unavailable', 'an outage is never "nothing to do"');
  assert.equal((await loadOrganizationNotices(org, respond(200, { ...full, contract: 'x' }))).state, 'unavailable');
});
