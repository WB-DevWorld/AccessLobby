import assert from 'node:assert/strict';
import test from 'node:test';
import type { AdminAccess } from '../lib/admin-model';
import { accountLoginDestination, accountLoginReturn } from '../lib/auth-return';
import { handleListingDecision, handleOrganizationListingChange, listingDecisionNotices, organizationListingNotices, organizationListingState,
  parseOrganizationListing } from '../lib/organization-listing';

const id = '11111111-1111-4111-8111-111111111111', publicId = '22222222-2222-4222-8222-222222222222', origin = 'https://web.example';
const description = 'We cook lunch for offices.';
const listing = (change = {}, top = {}) => ({ contract: 'accesslobby.organization-listing.v0.1', organizationId: id, canChange: true,
  listing: { publicId, description, listed: true, blocked: false, openToEveryone: true, version: '2', changedAt: '2026-12-24T12:00:00.000Z', ...change },
  visibility: { periodDays: 28, minimum: 5, since: null, current: { browsed: { value: 0 }, found: { value: 0 }, opened: { value: 0 } }, previous: null }, ...top });
const post = (body: Record<string, string>, from = origin) => new Request(`${origin}/x`, { method: 'POST',
  headers: { origin: from, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body) });
const notice = (response: Response) => new URL(response.headers.get('location')!).searchParams.get('notice');

test('the owner sees the true state, and an answer that contradicts itself is never shown', () => {
  const label = (change = {}) => organizationListingState(parseOrganizationListing(listing(change), id)!).label;
  assert.deepEqual([label(), label({ openToEveryone: false }), label({ listed: false }), label({ listed: false, blocked: true })], ['Public', 'Listed', 'Not listed', 'Taken down']);
  for (const bad of [{ blocked: true }, { description: null }, { publicId: null }, { listed: 'true' }, { version: 2 }]) assert.equal(parseOrganizationListing(listing(bad), id), null, JSON.stringify(bad));
  assert.equal(parseOrganizationListing(listing({}, { organizationId: publicId }), id), null);
  assert.equal(parseOrganizationListing(listing({}, { visibility: null }), id), null, 'missing totals are an outage, not an empty report');
  assert.equal(parseOrganizationListing(listing({ publicId: null, description: null, listed: false }, { visibility: null }), id)?.visibility, null);
  assert.equal(accountLoginReturn(`/organizations/${id}/listing`), `/organizations/${id}/listing`);
  assert.equal(accountLoginDestination(`/organizations/${id}/listing`), 'the organization’s public listing');
});

test('saving an organization’s listing reports only what the API confirmed', async () => {
  const send = (body: Record<string, string>, api: (path: string, init: { method: string; body: object }) => Promise<Response>, signedIn = true, from = origin) =>
    handleOrganizationListingChange(post(body, from), origin, id, { hasSession: async () => signedIn, api });
  const form = { description: `  ${description}\r\n`, listed: 'true', expectedVersion: '1' };
  let sent: unknown;
  assert.equal(notice(await send(form, async (path, init) => { sent = [path, init.body]; return Response.json({ ...listing(), changed: true }); })), 'listed');
  assert.deepEqual(sent, [`/v1/organizations/${id}/listing`, { description, listed: true, expectedVersion: '1' }]);
  assert.equal(notice(await send(form, async () => Response.json({ ...listing(), changed: false }))), 'unchanged');
  assert.equal(notice(await send(form, async () => Response.json({ ...listing({ listed: false }), changed: true }))), 'unavailable');
  assert.equal(notice(await send(form, async () => { throw new Error('lost'); })), 'unavailable');
  for (const code of ['organization_listing_blocked', 'stale_organization_listing', 'organization_owner_required']) {
    assert(organizationListingNotices[code]);
    assert.equal(notice(await send(form, async () => Response.json({ error: code }, { status: code === 'organization_owner_required' ? 403 : 409 }))), code);
  }
  const never = async () => { assert.fail('must not reach the API'); };
  assert.equal((await send(form, never, true, 'https://evil.example')).status, 403);
  assert.equal((await send({ ...form, extra: '1' }, never)).status, 400);
  assert.equal((await send({ ...form, listed: 'yes' }, never)).status, 400);
  assert.equal(new URL((await send(form, never, false)).headers.get('location')!).searchParams.get('returnTo'), `/organizations/${id}/listing`);
});

test('an operator’s decision needs the role, and only the confirmed decision is reported', async () => {
  const send = (body: Record<string, string>, reply: () => Response, manageRegistration = true) => handleListingDecision(post(body), origin, id, {
    getAccess: async () => ({ state: 'ready', access: { capabilities: { manageRegistration } } as unknown as AdminAccess }), api: async () => reply() });
  const form = { blocked: 'true', reference: 'case:12', expectedVersion: '2' };
  const saved = (blocked: boolean) => () => Response.json({ contract: 'accesslobby.admin.v0.1', organizationId: id, changed: true, directory: { publicId, description, listed: false, blocked, version: '3' } });
  assert.equal(notice(await send(form, saved(true))), 'blocked');
  assert.equal(notice(await send({ ...form, blocked: 'false' }, saved(false))), 'allowed');
  assert.equal(notice(await send(form, saved(false))), 'unavailable');
  assert.equal(notice(await send(form, () => Response.json({ error: 'stale_organization_listing' }, { status: 409 }))), 'stale_organization_listing');
  assert(listingDecisionNotices.stale_organization_listing);
  assert.equal((await send(form, () => assert.fail('must not reach the API'), false)).status, 403);
  assert.equal((await send({ ...form, reference: 'a b' }, () => assert.fail('must not reach the API'))).status, 400);
});
