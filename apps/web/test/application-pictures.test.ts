import assert from 'node:assert/strict';
import test from 'node:test';
import type { AdminAccess } from '../lib/admin-model';
import { applicationCategories } from '../lib/application-categories';
import { applicationListingNotices } from '../lib/application-directory';
import { handleAddPicture, handlePictureDecision, handleRemovePicture, maximumPictureBytes, parseOperatorPictures, pictureDecisionNotices, privatePicture,
  publishedPicture } from '../lib/application-pictures';
import { operatorLoginReturn } from '../lib/auth-return';

const id = '11111111-1111-4111-8111-111111111111', pictureId = '22222222-2222-4222-8222-222222222222', origin = 'https://web.example';
const description = 'The list of kitchens nearby', shown = { id: pictureId, description, width: 1200, height: 800 };
const listing = (items: unknown[], changed = true) => ({ contract: 'accesslobby.application-listing.v0.1', application: { id, name: 'Lunch', status: 'active' }, canChange: true, changed,
  listing: { description: null, category: null, listed: false, shown: false, openToEveryone: true, block: null, version: '0', changedAt: null, changedAutomatically: false },
  longDescription: { text: null, origin: null, sources: [], version: '0', waiting: false, aiAvailable: false }, pictures: { items, limit: 4, blocked: false } });
const notice = (response: Response) => new URL(response.headers.get('location')!).searchParams.get('notice');
type Api = (path: string, init: { method: string; body?: object }) => Promise<Response>;
const never: Api = async () => assert.fail('must not reach the API');

test('the website and the API know the same categories', async () => {
  // Not a plain import: the website's image is built, and type-checked, without the API's source.
  const apiSource = '../../api/src/application-categories';
  const api = await import(apiSource) as { applicationCategories: unknown };
  assert.deepEqual(applicationCategories, api.applicationCategories);
});

test('adding a picture sends the file once and reports only what the API confirmed', async () => {
  const bytes = Buffer.from('a small picture');
  const post = (fields: Record<string, string | Blob>, api: Api, from = origin, signedIn = true) => {
    const form = new FormData(); for (const [key, value] of Object.entries(fields)) form.append(key, value);
    return handleAddPicture(new Request(`${origin}/x`, { method: 'POST', headers: { origin: from }, body: form }), origin, id, { hasSession: async () => signedIn, api });
  };
  const file = new File([bytes], 'x.png', { type: 'image/png' }), fields = { picture: file, description: ` ${description}\r\n` };
  let sent: unknown;
  assert.equal(notice(await post(fields, async (path, init) => { sent = [path, init]; return Response.json(listing([shown])); })), 'picture_added');
  assert.deepEqual(sent, [`/v1/applications/${id}/pictures`, { method: 'POST', body: { image: bytes.toString('base64'), description } }]);
  assert.equal(notice(await post(fields, async () => Response.json(listing([])))), 'unavailable');
  assert.equal(notice(await post(fields, async () => { throw new Error('lost'); })), 'unavailable');
  for (const code of ['invalid_application_picture', 'invalid_application_picture_size', 'application_picture_turned', 'invalid_application_picture_description', 'application_pictures_full', 'application_pictures_blocked']) {
    assert(applicationListingNotices[code]);
    assert.equal(notice(await post(fields, async () => Response.json({ error: code }, { status: 409 }))), code);
  }
  for (const picture of [new File([], 'x.png'), new File([new Uint8Array(maximumPictureBytes + 1)], 'x.png'), new File([new Uint8Array(9 * maximumPictureBytes)], 'x.png')]) {
    assert.equal(notice(await post({ ...fields, picture }, never)), 'invalid_application_picture');
  }
  assert.equal((await post({ ...fields, extra: 'x' }, never)).status, 400);
  assert.equal((await post(fields, never, 'https://evil.example')).status, 403);
  assert.equal(new URL((await post(fields, never, origin, false)).headers.get('location')!).searchParams.get('returnTo'), `/apps/manage/${id}/listing`);
});

test('removing a picture names one picture and reports only what the API confirmed', async () => {
  const post = (body: Record<string, string>, api: Api) => handleRemovePicture(new Request(`${origin}/x`, { method: 'POST',
    headers: { origin, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body) }), origin, id, { hasSession: async () => true, api });
  let sent: unknown;
  assert.equal(notice(await post({ picture: pictureId }, async (path, init) => { sent = [path, init]; return Response.json(listing([])); })), 'picture_removed');
  assert.deepEqual(sent, [`/v1/applications/${id}/pictures/${pictureId}`, { method: 'DELETE' }]);
  assert.equal(notice(await post({ picture: pictureId }, async () => Response.json(listing([shown])))), 'unavailable');
  assert.equal(notice(await post({ picture: pictureId }, async () => Response.json(listing([], false)))), 'unchanged');
  assert.equal((await post({ picture: '../x' }, never)).status, 400);
});

test('a public picture may be kept for a short time; one for signed-in people never is', async () => {
  const image = (type = 'image/png') => new Response('picture', { headers: { 'content-type': type } });
  const read = (reply: () => Response, own: (path: string) => Promise<Response | null> = async () => assert.fail('an open directory needs no session')) => publishedPicture(pictureId, own, async () => reply());
  const cache = (response: Response) => [response.status, response.headers.get('cache-control')];
  const open = await read(image), closed = () => Response.json({ error: 'directory_sign_in_required' }, { status: 403 }), kept = 'private, no-store, max-age=0';
  assert.deepEqual([...cache(open), open.headers.get('content-type'), await open.text()], [200, 'public, max-age=300', 'image/png', 'picture']);
  assert.deepEqual(cache(await read(closed, async path => { assert.equal(path, `/v1/directory/pictures/${pictureId}`); return image('image/jpeg'); })), [200, kept]);
  assert.deepEqual(cache(await read(closed, async () => null)), [404, kept]);
  assert.deepEqual(cache(await read(() => Response.json({}, { status: 404 }))), [404, kept]);
  assert.equal((await read(() => image('text/html'))).status, 503, 'only pictures are passed on');
  assert.equal((await read(() => { throw new Error('down'); })).status, 503);
  assert.equal((await publishedPicture('../admin', async () => null, async () => assert.fail('no request for an impossible ID'))).status, 404);
  assert.deepEqual(cache(await privatePicture('/v1/applications', id, pictureId, async path => { assert.equal(path, `/v1/applications/${id}/pictures/${pictureId}`); return image(); })), [200, kept]);
  assert.equal((await privatePicture('/v1/admin/applications', id, pictureId, async () => { throw new Error('signed_out'); })).status, 404);
});

test('an operator’s decision about pictures reports only what the API confirmed', async () => {
  const page = `/admin/applications/${id}/pictures`, form = { blocked: 'true', reference: 'case:12' };
  const send = (body: Record<string, string>, reply: () => Response, manageRegistration = true) => handlePictureDecision(new Request(`${origin}/x`, { method: 'POST',
    headers: { origin, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body) }), origin, id, {
    getAccess: async () => ({ state: 'ready', access: { capabilities: { manageRegistration } } as unknown as AdminAccess }), api: async () => reply() });
  const state = (blocked: boolean, changed = true) => ({ contract: 'accesslobby.application-pictures.v0.1', application: { id, name: 'Lunch' }, blocked, pictures: [shown], canChange: true, changed });
  assert.equal(notice(await send(form, () => Response.json(state(true)))), 'blocked');
  assert.equal(notice(await send({ ...form, blocked: 'false' }, () => Response.json(state(false)))), 'allowed');
  assert.equal(notice(await send(form, () => Response.json(state(true, false)))), 'unchanged');
  assert.equal(notice(await send(form, () => Response.json(state(false)))), 'unavailable');
  assert.equal(notice(await send(form, () => Response.json({ error: 'protected_application' }, { status: 403 }))), 'protected_application');
  assert(pictureDecisionNotices.protected_application);
  assert.match((await send(form, () => Response.json({ error: 'operator_step_up_required' }, { status: 403 }))).headers.get('location')!, /pictures/);
  assert.equal((await send(form, () => assert.fail('must not reach the API'), false)).status, 403);
  assert.equal((await send({ ...form, reference: 'a b' }, () => assert.fail('must not reach the API'))).status, 400);
  assert.equal(operatorLoginReturn(page), page);
  assert.equal(parseOperatorPictures({ ...state(true), pictures: [{ ...shown, id: 'x' }] }), null);
});
