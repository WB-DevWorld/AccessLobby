import assert from 'node:assert/strict';
import { test } from 'node:test';
import { handleOrganizationContactAction } from '../lib/organization-contacts';
import { parseOrganizationEvents } from '../lib/organization-inspection';
import { parseOrganizationOverview } from '../lib/organization-workspace';
import type { CurrentIdentityResult } from '../lib/current-identity-model';

const origin = 'https://accesslobby.example.test', org = '11111111-1111-4111-8111-111111111111', person = '22222222-2222-4222-8222-222222222222';
const identity: CurrentIdentityResult = { state: 'ready', person: { id: person, status: 'active' } }, at = '2026-12-22T10:00:00.000Z';
const billing = { kind: 'billing', name: null, email: 'billing@example.test', updatedAt: at };
const overview = (viewerRole: string, contacts?: unknown) => ({ contract: 'accesslobby.organization-overview.v0.1', person: { id: person },
  organization: { id: org, name: 'Example' }, viewerRole, ...(contacts === undefined ? {} : { contacts }) });

test('contacts are read only for owners and administrators, and an incomplete answer is not shown as empty', () => {
  assert.deepEqual(parseOrganizationOverview(overview('owner', [billing]), org, person)?.contacts, [billing]);
  assert.deepEqual(parseOrganizationOverview(overview('administrator', []), org, person)?.contacts, []);
  for (const value of [undefined, 'x', [billing, billing], [{ ...billing, kind: 'legal' }], [{ ...billing, updatedAt: 'x' }]]) {
    assert.equal(parseOrganizationOverview(overview('owner', value), org, person)?.contacts, null);
  }
  assert.equal(parseOrganizationOverview(overview('member', [billing]), org, person)?.contacts, null);
});

test('a contact change makes one call with what the page showed, and never puts the address in a link', async () => {
  const calls: { path: string; init: { method: string; body: object } }[] = [];
  const form = { intent: 'save', kind: 'billing', name: ' Accounts ', email: 'new@example.test', expectedName: '', expectedEmail: 'billing@example.test' };
  const run = async (fields: Record<string, string>, reply: object, status = 200) => (await handleOrganizationContactAction(new Request(`${origin}/x`, { method: 'POST',
    headers: { origin, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields) }), origin, org,
  { getIdentity: async () => identity, api: async (path, init) => { calls.push({ path, init }); return Response.json(reply, { status }); } }));
  const where = async (response: Promise<Response>) => (await response).headers.get('location');
  const saved = { contract: 'accesslobby.organization-contacts.v0.1', organizationId: org, kind: 'billing', contact: { name: 'Accounts', email: 'new@example.test' }, changed: true };
  const page = `${origin}/organizations/${org}`;
  assert.equal(await where(run(form, saved)), `${page}?section=settings&notice=contact`);
  assert.deepEqual(calls, [{ path: `/v1/organizations/${org}/contacts/billing`, init: { method: 'PUT',
    body: { contact: { name: 'Accounts', email: 'new@example.test' }, expected: { name: null, email: 'billing@example.test' } } } }]);
  assert.equal(await where(run({ ...form, intent: 'remove' }, { ...saved, contact: null })), `${page}?section=settings&notice=contact_removed`);
  assert.equal((calls[1]!.init.body as { contact: unknown }).contact, null);
  assert.equal(await where(run(form, { ...saved, contact: null })), `${page}?section=settings&error=action_unconfirmed`);
  assert.equal(await where(run(form, { error: 'stale_organization_contact' }, 409)), `${page}?section=settings&error=stale_organization_contact`);
  assert.equal(await where(run({ ...form, email: '' }, saved)), `${page}?section=settings&error=invalid_organization_contact`);
  assert.equal((await run({ ...form, kind: 'legal' }, saved)).status, 400);
  assert.equal(calls.length, 4);
});

test('organization history shows every event, including one this page has no words for', () => {
  const event = (id: string, action: string) => ({ id, actorPersonId: person, targetPersonId: null, action, occurredAt: at });
  const page = parseOrganizationEvents({ contract: 'accesslobby.admin.v0.1', organizationId: org, nextCursor: null,
    events: [event('3', 'organization.type_declared'), event('2', 'organization.contact_changed'), event('1', 'organization.future_event')] }, org);
  assert.deepEqual(page?.items.map(item => item.action), ['organization.type_declared', 'organization.contact_changed', 'organization.event']);
});
