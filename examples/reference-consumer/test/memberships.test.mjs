import assert from 'node:assert/strict';
import test from 'node:test';
import { describeOrganizationType, loadMemberships, loadSharedOrganization, mayActForOrganization, membershipsContractHeader, selectedMembership } from '../memberships.mjs';
import { mayViewPrivate } from '../policy.mjs';

const personId = '76257b81-2222-4444-aaaa-638fa68c529c';
const organization = { id: '19d98b15-3333-4444-bbbb-7dad53c3fc97', name: 'Example cooperative', role: 'member' };
const session = { personId, accessToken: 'server-only-token', selectedOrganizationId: organization.id };
const answer = (person = personId, organizations = [organization], status = 200) => ({
  ok: status === 200,
  status,
  json: async () => ({ contract: 'accesslobby.memberships.v0.1', person: { id: person }, organizations }),
});

test('self-scoped memberships are display context, never a local resource grant', async () => {
  const organizations = await loadMemberships('https://api.example.test', session, async (url, options) => {
    assert.equal(url, 'https://api.example.test/v1/my-organizations');
    assert.equal(options.headers.authorization, 'Bearer server-only-token');
    return answer();
  });
  assert.deepEqual(selectedMembership(session, organizations), organization);
  assert.equal(mayViewPrivate(personId, new Set()), false);
  assert.equal(mayViewPrivate(personId, new Set([personId])), true);
  assert.equal(selectedMembership(session, []), undefined); // Removal invalidates a chosen context.
});

test('reject mismatched person, malformed membership and unavailable API', async () => {
  await assert.rejects(loadMemberships('https://api.example.test', session, async () => answer('another-person')));
  await assert.rejects(loadMemberships('https://api.example.test', session, async () => answer(personId, [{ ...organization, role: 'owner', id: 'invalid' }])));
  await assert.rejects(loadMemberships('https://api.example.test', session, async () => answer(personId, [organization, organization])));
  await assert.rejects(loadMemberships('https://api.example.test', session, async () => answer(personId, [], 401)));
});

test('v0.1 sends no contract header; the organisation profile is an explicit v0.2 opt-in', async () => {
  await loadMemberships('https://api.example.test', session, async (_url, options) => {
    assert.deepEqual(Object.keys(options.headers), ['authorization']);
    return answer();
  });
  // A v0.1 caller refuses a v0.2 reply rather than silently reading new fields.
  await assert.rejects(loadMemberships('https://api.example.test', session, async () => ({ ok: true, status: 200,
    json: async () => ({ contract: 'accesslobby.memberships.v0.2', person: { id: personId }, organizations: [organization] }) })));

  const typed = { ...organization, organizationStatus: 'active', organizationType: 'cooperative', typeStatus: 'self_described', businessCategory: 'Cocoa farming' };
  const untyped = { id: '29d98b15-3333-4444-bbbb-7dad53c3fc97', name: 'Book club', role: 'owner', organizationStatus: 'active', organizationType: null, typeStatus: 'self_described', businessCategory: null };
  const v2 = (organizations, contract = 'accesslobby.memberships.v0.2') => async (_url, options) => {
    assert.equal(options.headers[membershipsContractHeader], 'accesslobby.memberships.v0.2');
    return { ok: true, status: 200, json: async () => ({ contract, person: { id: personId }, organizations }) };
  };
  const organizations = await loadMemberships('https://api.example.test', session, v2([typed, untyped]), { organizationProfile: true });
  assert.deepEqual(organizations, [typed, untyped]);
  assert.equal(describeOrganizationType(organizations[0]), 'cooperative (self-described)');
  assert.equal(describeOrganizationType(organizations[1]), 'Type not set');
  assert.equal(describeOrganizationType({ ...typed, typeStatus: 'verified' }), 'cooperative (verified)');
  // A suspended organization is listed honestly but gives no authority to act for it.
  const suspended = { ...untyped, organizationStatus: 'suspended' };
  assert.deepEqual(await loadMemberships('https://api.example.test', session, v2([typed, suspended]), { organizationProfile: true }), [typed, suspended]);
  assert.equal(mayActForOrganization(typed), true); assert.equal(mayActForOrganization(suspended), false);
  assert.equal(mayActForOrganization(organization), true); assert.equal(mayActForOrganization(undefined), false);
  // The profile is display context only: it never becomes a local permission.
  assert.equal(mayViewPrivate(personId, new Set()), false);
  for (const bad of [{ ...typed, organizationStatus: 'closed' }, { ...typed, organizationStatus: undefined }, { ...typed, organizationType: 'supplier' }, { ...typed, typeStatus: 'trusted' }, { ...untyped, typeStatus: 'verified' },
    { ...typed, businessCategory: ' x' }, { ...typed, businessCategory: 'a'.repeat(81) }, { id: typed.id, name: typed.name, role: typed.role }]) {
    await assert.rejects(loadMemberships('https://api.example.test', session, v2([bad]), { organizationProfile: true }), undefined, JSON.stringify(bad));
  }
  await assert.rejects(loadMemberships('https://api.example.test', session, v2([typed], 'accesslobby.memberships.v0.1'), { organizationProfile: true }));
});

test('v0.3 gives at most the one organization the person chose for this app', async () => {
  const shared = { ...organization, organizationStatus: 'active', organizationType: null, typeStatus: 'self_described', businessCategory: null };
  const path = '/apps/connected/sample-app/organization';
  const reply = (choice, organizations) => async (_url, options) => {
    assert.equal(options.headers[membershipsContractHeader], 'accesslobby.memberships.v0.3');
    return { ok: true, status: 200, json: async () => ({ contract: 'accesslobby.memberships.v0.3', person: { id: personId }, choice, organizations }) };
  };
  const load = (choice, organizations) => loadSharedOrganization('https://api.example.test', session, 'sample-app', reply(choice, organizations));
  assert.deepEqual(await load({ state: 'chosen', path }, [shared]), { state: 'chosen', choosePath: path, organization: shared });
  assert.deepEqual(await load({ state: 'not_chosen', path }, []), { state: 'not_chosen', choosePath: path, organization: null });
  for (const bad of [[{ state: 'none', path }, [shared]], [{ state: 'chosen', path }, []], [{ state: 'chosen', path }, [shared, shared]],
    [{ state: 'chosen', path: 'https://attacker.example' }, [shared]], [{ state: 'other', path }, []], [undefined, []]]) await assert.rejects(load(...bad));
});
