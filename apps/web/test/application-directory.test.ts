import assert from 'node:assert/strict';
import test from 'node:test';
import { applicationListingNotices, getDirectoryApplication, handleListingChange, handleLongDescriptionChange, listingState,
  parseDirectoryApplicationDetail, parseApplicationListing } from '../lib/application-directory';
import { parseAvailableApplications } from '../lib/applications';

const id = '11111111-1111-4111-8111-111111111111', origin = 'https://web.example';
const description = 'Order lunch from places near you.';
const app = { clientId: 'lunch', name: 'Lunch', description, category: 'food', signupOpen: true, logo: false, launchUrl: 'https://lunch.example.org/' };
const listing = (change = {}, top = {}) => ({ contract: 'accesslobby.application-listing.v0.1', application: { id, name: 'Lunch', status: 'active' }, canChange: true,
  pictures: { items: [], limit: 4, blocked: false },
  listing: { description, category: 'food', listed: true, shown: true, openToEveryone: true, block: null, version: '3', changedAt: '2026-12-22T15:00:00.000Z', changedAutomatically: false, ...change },
  longDescription: { text: null, origin: null, sources: [], version: '0', changedAt: null, waiting: false, aiAvailable: true }, ...top });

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
  const post = (body: Record<string, string>, api: (path: string, init: { method: string; body?: object }) => Promise<Response>, signedIn = true, from = origin) =>
    handleListingChange(new Request(`${origin}/x`, { method: 'POST', headers: { origin: from, 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(body) }), origin, id, { hasSession: async () => signedIn, api });
  const form = { description: `  ${description}\r\n`, listed: 'true', expectedVersion: '2' };
  const notice = (response: Response) => new URL(response.headers.get('location')!).searchParams.get('notice');
  let sent: unknown;
  const saved = await post(form, async (path, init) => { sent = [path, init.body]; return Response.json({ ...listing(), changed: true }); });
  assert.deepEqual(sent, [`/v1/applications/${id}/listing`, { description, listed: true, expectedVersion: '2' }]);
  assert.equal(notice(saved), 'listed');
  await post({ ...form, category: '' }, async (_path, init) => { sent = init.body; return Response.json({}); });
  assert.deepEqual(sent, { description, listed: true, expectedVersion: '2', category: null });
  assert.equal(notice(await post({ ...form, category: 'food' }, async () => Response.json({ ...listing(), changed: true }))), 'listed');
  assert.equal(notice(await post({ ...form, category: 'jobs' }, async () => Response.json({ ...listing(), changed: true }))), 'unavailable');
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
  assert.equal((await post({ ...form, category: 'nonsense' }, never)).status, 400);
  const signedOut = await post(form, never, false);
  assert.equal(new URL(signedOut.headers.get('location')!).searchParams.get('returnTo'), `/apps/manage/${id}/listing`);
});

test('the signed-in list shows a valid description and still lists an app without one', () => {
  const answer = (value: unknown) => parseAvailableApplications({ contract: 'accesslobby.applications.v0.1',
    applications: [{ id, name: 'Lunch', admission: 'authenticated_open', admitted: true, ...(value === undefined ? {} : { description: value }) }] })?.[0];
  assert.equal(answer(description)?.description, description);
  for (const value of [undefined, 5, 'short']) assert.equal('description' in answer(value)!, false);
});

const longText = 'Lunch shows kitchens nearby and what they cook.\n\nPeople choose a dish and a delivery time.';
const detail = (longDescription: unknown, change = {}) => ({ contract: 'accesslobby.application-directory.v0.1', application: { ...app, longDescription, ...change } });

test('an app page shows a long text only with a known author, and only safe source links', async () => {
  const sources = [{ url: 'https://lunch.example.org/about', title: 'About' }];
  assert.equal(parseDirectoryApplicationDetail(detail(null), 'lunch')?.longDescription, null);
  assert.deepEqual(parseDirectoryApplicationDetail(detail({ text: longText, writtenByAi: true, sources: [...sources, { url: 'javascript:alert(1)', title: 'x' }, { url: 'http://plain.example/', title: 'x' },
    { url: 'https://user:pass@x.example/', title: 'x' }] }), 'lunch')?.longDescription, { text: longText, writtenByAi: true, sources });
  for (const bad of [undefined, { text: longText, sources }, { text: longText, writtenByAi: 'false', sources }, { text: 'short', writtenByAi: true, sources }, { text: longText, writtenByAi: true }]) {
    assert.equal(parseDirectoryApplicationDetail(detail(bad), 'lunch'), null, JSON.stringify(bad));
  }
  const owner = { id, name: 'Kitchen company' };
  assert.deepEqual(parseDirectoryApplicationDetail(detail(null, { organization: owner }), 'lunch')?.organization, owner);
  assert.equal(parseDirectoryApplicationDetail(detail(null), 'lunch')?.organization, null);
  assert.equal(parseDirectoryApplicationDetail(detail(null, { organization: { id: '../x', name: 'Kitchen' } }), 'lunch'), null);
  // Pictures and related apps are extras: damaged ones are left out, and the page stays.
  const picture = { id, description: 'The list of kitchens nearby', width: 1200, height: 800 }, other = { ...app, clientId: 'dinner', name: 'Dinner', organization: null };
  const extras = (change: object) => { const { pictures, related } = parseDirectoryApplicationDetail(detail(null, change), 'lunch')!; return [pictures, related]; };
  assert.deepEqual(extras({ pictures: [picture], related: [other, { ...other, name: '' }] }), [[picture], [other]]);
  assert.deepEqual(extras({ pictures: [{ ...picture, id: '../x' }], related: 'x' }), [[], []]);
  assert.deepEqual(extras({}), [[], []]);
  assert.equal(parseDirectoryApplicationDetail(detail(null), 'other-app'), null, 'the answer must be for the app asked about');

  const answer = (response: () => Response) => getDirectoryApplication('lunch', async () => assert.fail('an open directory needs no session'), async () => response());
  assert.equal(await answer(() => Response.json({ error: 'application_not_found' }, { status: 404 })), 'missing');
  assert.equal(await answer(() => Response.json({}, { status: 503 })), 'unavailable');
  assert.equal(await answer(() => Response.json({})), 'unavailable');
  assert.equal(await answer(() => { throw new Error('down'); }), 'unavailable');
  assert.equal(await getDirectoryApplication('../admin', async () => null, async () => assert.fail('no request for an impossible ID')), 'missing');
  const closed = (own: (path: string) => Promise<Response | null>) => getDirectoryApplication('lunch', own, async () => Response.json({ error: 'directory_sign_in_required' }, { status: 403 }));
  assert.equal(await closed(async () => null), 'sign_in');
  assert.equal(await closed(async path => { assert.equal(path, '/v1/applications/directory/lunch'); return Response.json({ error: 'application_not_found' }, { status: 404 }); }), 'missing');
});

test('accepting or editing the AI text reports only what the API confirmed', async () => {
  const long = (change = {}) => ({ text: longText, origin: 'accepted', sources: [], version: '2', changedAt: '2026-12-22T15:00:00.000Z', waiting: false, aiAvailable: true, ...change });
  const post = async (body: Record<string, string>, reply: object, status = 200) => {
    let sent: unknown;
    const response = await handleLongDescriptionChange(new Request(`${origin}/x`, { method: 'POST', headers: { origin, 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(body) }), origin, id, { hasSession: async () => true, api: async (path, init) => { sent = [path, init.body]; return Response.json(reply, { status }); } });
    return { sent, status: response.status, notice: response.status === 303 ? new URL(response.headers.get('location')!).searchParams.get('notice') : null };
  };
  const saved = (change = {}, changed = true) => ({ ...listing({}, { longDescription: long(change) }), changed }), path = `/v1/applications/${id}/long-description`;
  assert.deepEqual(await post({ action: 'accept', expectedVersion: '1' }, saved()), { sent: [path, { action: 'accept', expectedVersion: '1' }], status: 303, notice: 'long_accepted' });
  assert.equal((await post({ action: 'accept', expectedVersion: '1' }, saved({}, false))).notice, 'unchanged');
  assert.equal((await post({ action: 'accept', expectedVersion: '1' }, saved({ origin: 'ai' }))).notice, 'unavailable', 'the label is still there');
  assert.deepEqual(await post({ action: 'save', text: ` ${longText.replace('\n\n', '\r\n\r\n')} `, expectedVersion: '1' }, saved({ origin: 'owner' })),
    { sent: [path, { action: 'save', text: longText, expectedVersion: '1' }], status: 303, notice: 'long_saved' });
  assert.equal((await post({ action: 'save', text: longText, expectedVersion: '1' }, saved({ origin: 'owner', text: `${longText} More.` }))).notice, 'unavailable');
  assert.equal((await post({ action: 'save', text: ' ', expectedVersion: '1' }, saved({ origin: 'owner', text: null }))).notice, 'long_removed');
  assert.equal((await post({ action: 'save', text: 'x', expectedVersion: '1' }, { error: 'stale_long_description' }, 409)).notice, 'stale_long_description');
  for (const bad of [{ action: 'save', expectedVersion: '1' }, { action: 'accept', text: longText, expectedVersion: '1' }, { action: 'other', text: '', expectedVersion: '1' }, { action: 'accept', expectedVersion: 'x' }]) {
    assert.deepEqual(await post(bad as Record<string, string>, {}), { sent: undefined, status: 400, notice: null }, JSON.stringify(bad));
  }
});
