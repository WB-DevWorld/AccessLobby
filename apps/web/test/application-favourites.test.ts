import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AppCards } from '../components/app-cards';
import { applicationFavouriteContract, handleFavouriteChange } from '../lib/application-favourites';
import { continueApplication, groupApplications, orderApplications } from '../lib/application-order';
import { parseAvailableApplications, type AvailableApplication } from '../lib/applications';

const origin = 'https://account.example.test', id = '11111111-1111-4111-8111-111111111111';
const app = (name: string, extra: Partial<AvailableApplication> = {}): AvailableApplication =>
  ({ id: `${name.toLowerCase()}-id`, name, admission: 'authenticated_open', admitted: true, ...extra });
const used = (day: number) => ({ lastUsedAt: `2026-12-${String(day).padStart(2, '0')}T10:00:00.000Z` });

test('"Continue to" offers the app used last, and only one the person can open', () => {
  const opens = { launchUrl: 'https://app.example.test/' };
  assert.equal(continueApplication([app('Early', { ...used(3), ...opens }), app('Late', { ...used(9), ...opens }), app('Never', opens)])?.name, 'Late');
  assert.equal(continueApplication([app('Shut', { ...used(9), ...opens, admitted: false }), app('No address', used(8)), app('Never', opens)]), null);
});

test('favourites come first, then the five most recently used, and each app appears once', () => {
  const apps = [app('Zebra'), app('Apple'), app('Old', used(1)), app('New', used(9)), app('Star', { favourite: true, ...used(12) }),
    ...[2, 3, 4, 5].map(day => app(`Day${day}`, used(day)))];
  const { favourites, recent, others } = groupApplications(apps);
  assert.deepEqual(favourites.map(item => item.name), ['Star']);
  assert.deepEqual(recent.map(item => item.name), ['New', 'Day5', 'Day4', 'Day3', 'Day2']);
  assert.deepEqual(others.map(item => item.name), ['Apple', 'Old', 'Zebra']);
  assert.equal(new Set(orderApplications(apps)).size, apps.length);
});

test('the personal fields are optional, and a malformed one never hides the app', () => {
  const parse = (extra: object) => parseAvailableApplications({ contract: 'accesslobby.applications.v0.1',
    applications: [{ id, name: 'Lunch', admission: 'authenticated_open', ...extra }] })![0]!;
  const good = parse({ favourite: true, ...used(9) });
  assert.equal(good.favourite, true); assert.equal(good.lastUsedAt, used(9).lastUsedAt);
  for (const bad of [{}, { favourite: false, lastUsedAt: null }, { favourite: 'yes', lastUsedAt: 'yesterday' }]) {
    const parsed = parse(bad); assert(!('favourite' in parsed)); assert(!('lastUsedAt' in parsed));
  }
});

test('the app list groups only when there is something to group; the home card has no buttons', () => {
  const html = (applications: AvailableApplication[], props = {}) => renderToStaticMarkup(createElement(AppCards, { applications, ...props }));
  assert.doesNotMatch(html([app('Lunch')]), /Favourites<|Recently used<|Other apps</);
  const grouped = html([app('Lunch', { favourite: true }), app('Ledger', used(9))]);
  assert.match(grouped, /Favourites<[\s\S]*Lunch[\s\S]*Recently used<[\s\S]*Ledger/);
  assert.match(grouped, /Only you can see/); assert.doesNotMatch(grouped, /Other apps</);
  assert.match(grouped, /aria-label="Remove from favourites: Lunch"/); assert.match(grouped, /aria-label="Add to favourites: Ledger"/);
  assert.doesNotMatch(html([app('Lunch', { favourite: true })], { compact: true }), /<form|<button/);
});

const post = (change: (form: URLSearchParams) => void = () => {}, headers: Record<string, string> = {}) => {
  const form = new URLSearchParams({ applicationId: id, favourite: 'true', q: '' }); change(form);
  return new Request(`${origin}/apps/favourite`, { method: 'POST', headers: { origin, 'content-type': 'application/x-www-form-urlencoded', ...headers }, body: form });
};
const answer = (body: object, status = 200) => ({ hasSession: async () => true, api: async () => Response.json(body, { status }) });
const saved = { contract: applicationFavouriteContract, applicationId: id, favourite: true };

test('a favourite is sent once and reported only as the API confirms it', async () => {
  const calls: unknown[] = [];
  const done = await handleFavouriteChange(post(form => form.set('q', 'lunch & more')), origin,
    { hasSession: async () => true, api: async (path, init) => { calls.push([path, init]); return Response.json(saved); } });
  assert.deepEqual(calls, [[`/v1/applications/${id}/favourite`, { method: 'POST', body: { favourite: true } }]]);
  assert.equal(done.status, 303); assert.equal(done.headers.get('location'), `${origin}/apps?q=lunch+%26+more&favourite=added`);
  const notice = async (dependencies: ReturnType<typeof answer>, change?: (form: URLSearchParams) => void) =>
    new URL((await handleFavouriteChange(post(change), origin, dependencies)).headers.get('location')!).searchParams.get('favourite');
  assert.equal(await notice(answer({ ...saved, favourite: false }), form => form.set('favourite', 'false')), 'removed');
  assert.equal(await notice(answer({ error: 'application_not_found' }, 404)), 'gone');
  assert.equal(await notice(answer({ ...saved, favourite: false })), 'unavailable');
  assert.equal(await notice(answer({ error: 'rate_limited' }, 429)), 'unavailable');
  assert.equal(await notice({ hasSession: async () => true, api: async () => { throw new Error('reset'); } }), 'unavailable');
});

test('cross-site, malformed and signed-out requests never reach the API', async () => {
  const dependencies = { hasSession: async () => true, api: async (): Promise<Response> => { throw new Error('must not call'); } };
  const status = async (request: Request) => (await handleFavouriteChange(request, origin, dependencies)).status;
  assert.equal(await status(post(() => {}, { origin: 'https://attacker.invalid' })), 403);
  assert.equal(await status(post(() => {}, { 'content-type': 'text/plain' })), 400);
  for (const change of [(f: URLSearchParams) => f.set('applicationId', '../me'), (f: URLSearchParams) => f.set('favourite', 'yes'),
    (f: URLSearchParams) => f.delete('q'), (f: URLSearchParams) => f.append('favourite', 'false'), (f: URLSearchParams) => f.append('extra', '1'),
    (f: URLSearchParams) => f.set('q', 'x'.repeat(81))]) assert.equal(await status(post(change)), 400);
  const signedOut = await handleFavouriteChange(post(), origin, { ...dependencies, hasSession: async () => false });
  assert.equal(signedOut.status, 303); assert.doesNotMatch(signedOut.headers.get('location')!, /favourite=/);
});
