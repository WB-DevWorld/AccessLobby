import assert from 'node:assert/strict';
import test from 'node:test';
import { directoryHref, directoryQuery, getDirectory, getDirectoryOrganization, parseDirectory } from '../lib/directory';

const id = '11111111-1111-4111-8111-111111111111', description = 'Order lunch from places near you.';
const app = { clientId: 'lunch', name: 'Lunch', description, category: 'food', signupOpen: true, logo: false, launchUrl: 'https://lunch.example.org/', organization: { id, name: 'Kitchen company' } };
const organization = { id, name: 'Kitchen company', description: 'We cook lunch for offices.', organizationType: 'business', businessCategory: 'Catering' };
const group = (items: unknown[], nextCursor: string | null = null) => ({ items, nextCursor });
const answer = (change = {}) => ({ contract: 'accesslobby.directory.v0.1', query: '', kind: null, category: null, applications: group([app]), organizations: group([organization]), ...change });
const all = { q: '', kind: null, category: null, after: null } as const;

test('the directory accepts only complete public entries for the search it asked for', () => {
  assert.deepEqual(parseDirectory(answer(), all), { applications: group([app]), organizations: group([organization]) });
  assert.equal(parseDirectory(answer({ query: 'other' }), all), null);
  assert.equal(parseDirectory(answer({ kind: 'apps' }), all), null);
  assert.deepEqual(parseDirectory(answer({ kind: 'apps', organizations: null }), { q: '', kind: 'apps', category: null }), { applications: group([app]), organizations: null });
  assert.equal(parseDirectory(answer({ category: 'food' }), all), null, 'the answer must be for the category asked about');
  assert.equal(parseDirectory(answer({ applications: group([{ ...app, category: 'new-one' }]) }), all)?.applications?.items[0]!.category, null, 'an unknown category does not hide the app');
  for (const bad of [{ ...app, description: 'short' }, { ...app, name: '' }, { ...app, clientId: '../x' }, { ...app, signupOpen: 1 }, { ...app, organization: { id: 'x', name: 'Kitchen' } }]) {
    assert.equal(parseDirectory(answer({ applications: group([bad]) }), all), null);
  }
  for (const bad of [{ ...organization, id: 'x' }, { ...organization, organizationType: 'bank' }, { ...organization, businessCategory: 'a\nb' }, { ...organization, description: null }]) {
    assert.equal(parseDirectory(answer({ organizations: group([bad]) }), all), null, 'one damaged group is not an empty group');
  }
  assert.equal(parseDirectory(answer({ organizations: null }), all), null);
  assert.equal(parseDirectory(answer({ applications: group([app], 'a b') }), all), null);
  assert.equal(parseDirectory(answer({ applications: group([{ ...app, launchUrl: 'javascript:alert(1)' }]) }), all)?.applications?.items[0]!.launchUrl, null);
});

test('search links are bounded, and a later page belongs to one kind', () => {
  assert.deepEqual(directoryQuery({ q: ' lunch ' }), { q: 'lunch', kind: null, category: null, after: null });
  // Only apps have a category, so choosing one shows apps.
  assert.deepEqual(directoryQuery({ q: '', category: 'food' }), { q: '', kind: 'apps', category: 'food', after: null });
  assert.equal(directoryHref({ q: '', kind: 'apps', category: 'food', after: null }), '/directory?kind=apps&category=food');
  for (const bad of [{ q: ['a', 'b'] }, { q: 'x'.repeat(81) }, { kind: 'people' }, { kind: ['apps'] }, { category: 'nonsense' }, { category: ['food'] }, { kind: 'organizations', category: 'food' }, { after: 'abc' }, { kind: 'apps', after: 'a b' }]) assert.equal(directoryQuery(bad), null);
  assert.equal(directoryHref({ q: 'a&b', kind: 'organizations', category: null, after: 'abc' }), '/directory?q=a%26b&kind=organizations&after=abc');
  assert.equal(directoryHref(all), '/directory');
});

test('an outage is not an empty directory, and no token goes with an anonymous read', async () => {
  const nobody = async () => { assert.fail('an open directory needs no session'); };
  const reply = (status: number, body: unknown) => (async (_url: string, init: RequestInit) => {
    assert.equal(init.headers, undefined);
    return Response.json(body, { status });
  }) as unknown as typeof fetch;
  for (const status of [429, 503]) assert.equal(await getDirectory(all, nobody, reply(status, {})), null);
  assert.deepEqual(await getDirectory(all, nobody, reply(200, answer({ applications: group([]), organizations: group([]) }))), { applications: group([]), organizations: group([]) });
});

test('a directory closed to visitors asks them to sign in and shows it to signed-in people', async () => {
  const read = (own: (path: string) => Promise<Response | null>, refusal: unknown = { error: 'directory_sign_in_required' }) =>
    getDirectory({ ...all, q: 'lunch' }, own, (async () => Response.json(refusal, { status: 403 })) as unknown as typeof fetch);
  assert.equal(await read(async () => null), 'sign_in');
  assert.equal(await read(async () => Response.json({}, { status: 401 })), 'sign_in');
  let path = '';
  assert.deepEqual(await read(async asked => { path = asked; return Response.json(answer({ query: 'lunch' })); }), { applications: group([app]), organizations: group([organization]) });
  assert.equal(path, '/v1/directory?q=lunch');
  // Trouble is not a request to sign in.
  assert.equal(await read(async () => { throw new Error('identity_unavailable'); }), null);
  assert.equal(await read(async () => Response.json({}, { status: 503 })), null);
  assert.equal(await read(async () => null, { error: 'other' }), null);
});

test('an organization page is for the organization asked about, and an unlisted one is simply missing', async () => {
  const detail = (change = {}) => ({ contract: 'accesslobby.directory.v0.1', organization: { ...organization, applications: [app], moreApplications: false, ...change } });
  const read = (status: number, body: unknown, asked = id) => getDirectoryOrganization(asked, async () => null, (async () => Response.json(body, { status })) as unknown as typeof fetch);
  const shown = await read(200, detail());
  assert(typeof shown === 'object' && shown.applications.length === 1);
  assert.equal(await read(404, {}), 'missing');
  assert.equal(await read(503, {}), 'unavailable');
  assert.equal(await read(403, { error: 'directory_sign_in_required' }), 'sign_in');
  assert.equal(await read(200, detail({ id: '22222222-2222-4222-8222-222222222222' })), 'unavailable');
  assert.equal(await read(200, detail({ applications: [{ ...app, name: '' }] })), 'unavailable');
  assert.equal(await getDirectoryOrganization('../admin', async () => null, async () => assert.fail('no request for an impossible ID')), 'missing');
});
