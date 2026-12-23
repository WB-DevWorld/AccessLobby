import assert from 'node:assert/strict';
import test from 'node:test';
import { applicationListingNotices, directoryHref, directoryQuery, getApplicationDirectory, handleListingChange, listingState,
  parseApplicationDirectory, parseApplicationListing } from '../lib/application-directory';
import { parseAvailableApplications } from '../lib/applications';

const id = '11111111-1111-4111-8111-111111111111', origin = 'https://web.example';
const description = 'Order lunch from places near you.';
const app = { clientId: 'lunch', name: 'Lunch', description, signupOpen: true, logo: false, launchUrl: 'https://lunch.example.org/' };
const directory = (change = {}) => ({ contract: 'accesslobby.application-directory.v0.1', query: '', applications: [app], nextCursor: null, ...change });
const listing = (change = {}, top = {}) => ({ contract: 'accesslobby.application-listing.v0.1', application: { id, name: 'Lunch', status: 'active' }, canChange: true,
  listing: { description, listed: true, shown: true, openToEveryone: true, block: null, version: '3', changedAt: '2026-12-22T15:00:00.000Z', changedAutomatically: false, ...change }, ...top });

test('the directory page accepts only complete public entries for the search it asked for', () => {
  assert.deepEqual(parseApplicationDirectory(directory(), ''), { applications: [app], nextCursor: null });
  assert.equal(parseApplicationDirectory(directory({ query: 'other' }), ''), null);
  for (const bad of [{ ...app, description: 'short' }, { ...app, name: '' }, { ...app, clientId: '../x' }, { ...app, signupOpen: 1 }]) {
    assert.equal(parseApplicationDirectory(directory({ applications: [bad] }), ''), null);
  }
  assert.equal(parseApplicationDirectory(directory({ applications: [{ ...app, launchUrl: 'javascript:alert(1)' }] }), '')?.applications[0]!.launchUrl, null);
  assert.equal(parseApplicationDirectory(directory({ nextCursor: 'a b' }), ''), null);
});

test('search links are bounded and an outage is not an empty directory', async () => {
  assert.deepEqual(directoryQuery({ q: ' lunch ' }), { q: 'lunch', after: null });
  for (const bad of [{ q: ['a', 'b'] }, { q: 'x'.repeat(81) }, { after: 'a b' }, { after: ['a'] }]) assert.equal(directoryQuery(bad), null);
  assert.equal(directoryHref({ q: 'a&b', after: 'abc' }), '/directory?q=a%26b&after=abc');
  const nobody = async () => { assert.fail('an open directory needs no session'); };
  const answer = (status: number, body: unknown) => (async (_url: string, init: RequestInit) => {
    assert.equal(init.headers, undefined, 'no token goes with an anonymous read');
    return Response.json(body, { status });
  }) as unknown as typeof fetch;
  assert.equal(await getApplicationDirectory({ q: '', after: null }, nobody, answer(503, {})), null);
  assert.equal(await getApplicationDirectory({ q: '', after: null }, nobody, answer(429, {})), null);
  assert.deepEqual(await getApplicationDirectory({ q: '', after: null }, nobody, answer(200, directory({ applications: [] }))), { applications: [], nextCursor: null });
});

test('a directory closed to visitors asks them to sign in and shows it to signed-in people', async () => {
  const read = (own: (path: string) => Promise<Response | null>, refusal: unknown = { error: 'directory_sign_in_required' }) =>
    getApplicationDirectory({ q: 'lunch', after: null }, own, (async () => Response.json(refusal, { status: 403 })) as unknown as typeof fetch);
  assert.equal(await read(async () => null), 'sign_in');
  assert.equal(await read(async () => Response.json({}, { status: 401 })), 'sign_in');
  let path = '';
  assert.deepEqual(await read(async asked => { path = asked; return Response.json(directory({ query: 'lunch' })); }), { applications: [app], nextCursor: null });
  assert.equal(path, '/v1/applications/directory?q=lunch');
  // Trouble is not a request to sign in.
  assert.equal(await read(async () => { throw new Error('identity_unavailable'); }), null);
  assert.equal(await read(async () => Response.json({}, { status: 503 })), null);
  assert.equal(await read(async () => null, { error: 'other' }), null);
});

test('the owner sees whether the app is public and why', () => {
  const state = (change = {}) => listingState(parseApplicationListing(listing(change))!);
  assert.equal(state().label, 'Public');
  assert.equal(state({ openToEveryone: false }).label, 'Listed');
  assert.match(state({ openToEveryone: false }).detail, /^Signed-in people can find/);
  assert.match(state({ shown: false, block: 'inactive' }).detail, /not shown while the app is not active/);
  assert.match(state({ listed: false, shown: false, block: 'hidden' }).detail, /hidden/);
  assert.match(state({ listed: false, shown: false, block: 'restricted' }).detail, /entry grant/);
  assert.match(state({ listed: false, shown: false, changedAutomatically: true }).detail, /turned off/);
  // An answer that contradicts itself is never shown.
  for (const bad of [{ shown: false }, { block: 'hidden' }, { description: null }, { listed: false }, { block: 'other', shown: false }]) {
    assert.equal(parseApplicationListing(listing(bad)), null, JSON.stringify(bad));
  }
});

test('saving a listing reports only what the API confirmed', async () => {
  const post = (body: Record<string, string>, api: (path: string, init: { method: string; body: object }) => Promise<Response>, signedIn = true, from = origin) =>
    handleListingChange(new Request(`${origin}/x`, { method: 'POST', headers: { origin: from, 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(body) }), origin, id, { hasSession: async () => signedIn, api });
  const form = { description: `  ${description}\r\n`, listed: 'true', expectedVersion: '2' };
  const notice = (response: Response) => new URL(response.headers.get('location')!).searchParams.get('notice');
  let sent: unknown;
  const saved = await post(form, async (path, init) => { sent = [path, init.body]; return Response.json({ ...listing(), changed: true }); });
  assert.deepEqual(sent, [`/v1/applications/${id}/listing`, { description, listed: true, expectedVersion: '2' }]);
  assert.equal(notice(saved), 'listed');
  assert.equal(notice(await post({ ...form, listed: 'false' }, async () => Response.json({ ...listing({ listed: false, shown: false }), changed: true }))), 'saved');
  assert.equal(notice(await post(form, async () => Response.json({ ...listing({ listed: false, shown: false }), changed: true }))), 'unavailable');
  assert.equal(notice(await post(form, async () => { throw new Error('lost'); })), 'unavailable');
  for (const code of ['stale_application_listing', 'application_listing_restricted', 'application_description_required']) {
    assert(applicationListingNotices[code]);
    assert.equal(notice(await post(form, async () => Response.json({ error: code }, { status: 409 }))), code);
  }
  const never = async () => { assert.fail('must not reach the API'); };
  assert.equal((await post(form, never, true, 'https://evil.example')).status, 403);
  assert.equal((await post({ ...form, extra: '1' }, never)).status, 400);
  assert.equal((await post({ ...form, listed: 'yes' }, never)).status, 400);
  const signedOut = await post(form, never, false);
  assert.equal(new URL(signedOut.headers.get('location')!).searchParams.get('returnTo'), `/apps/manage/${id}/listing`);
});

test('the signed-in list shows a valid description and still lists an app without one', () => {
  const answer = (value: unknown) => parseAvailableApplications({ contract: 'accesslobby.applications.v0.1',
    applications: [{ id, name: 'Lunch', admission: 'authenticated_open', admitted: true, ...(value === undefined ? {} : { description: value }) }] })?.[0];
  assert.equal(answer(description)?.description, description);
  for (const value of [undefined, 5, 'short']) assert.equal('description' in answer(value)!, false);
});
