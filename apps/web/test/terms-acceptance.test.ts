import assert from 'node:assert/strict';
import test from 'node:test';
import { accountLoginDestination, accountLoginReturn } from '../lib/auth-return';
import { adminTermsVersionsContract, handleTermsAcceptance, handleTermsPublication, parseAccountTerms, parseAdminTerms, termsAcceptanceContract } from '../lib/terms-acceptance';

const origin = 'https://accesslobby.example.test';
const personId = 'c76d5f6b-f8f6-413b-b06b-19bfc95ff187';
const current = { version: '1.0', termsUrl: 'https://legal.accesslobby.com/terms', privacyUrl: 'https://legal.accesslobby.com/privacy', changes: 'The first published terms.', publishedAt: '2026-12-24T10:00:00.000Z' };
const at = '2026-12-24T11:00:00.000Z';
const waiting = { contract: termsAcceptanceContract, current, acceptedAt: null, accepted: [] };
const agreed = { ...waiting, acceptedAt: at, accepted: [{ version: '1.0', termsUrl: current.termsUrl, acceptedAt: at }] };
const published = { contract: adminTermsVersionsContract, canManage: true, pagesReady: true, versions: [{ ...current, publishedBy: personId, reference: 'ticket:terms', people: 0 }] };
const post = (path: string, fields: Record<string, string>, from = origin) => new Request(`${origin}${path}`, { method: 'POST',
  headers: { origin: from, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields) });
const notice = (response: Response) => new URL(response.headers.get('location')!, origin).searchParams.get('notice');

test('terms are shown only from a complete answer with safe page addresses', () => {
  assert.deepEqual(parseAccountTerms(waiting)?.current, current);
  assert.equal(parseAccountTerms({ ...waiting, current: null })?.current, null);
  assert.equal(parseAccountTerms(agreed)?.accepted.length, 1);
  for (const bad of [{ ...waiting, contract: 'other' }, { ...waiting, current: { ...current, termsUrl: 'javascript:alert(1)' } }, { ...waiting, current: null, acceptedAt: at },
    { ...agreed, accepted: [{ version: '<b>', termsUrl: current.termsUrl, acceptedAt: at }] }, null]) assert.equal(parseAccountTerms(bad), null);
  assert.equal(parseAdminTerms(published)?.versions[0]?.people, 0);
  assert.equal(parseAdminTerms({ ...published, versions: [{ ...published.versions[0], people: -1 }] }), null);
  assert.equal(accountLoginReturn('/identity/terms'), '/identity/terms'); assert.equal(accountLoginDestination('/identity/terms'), 'the terms of service');
});

test('agreeing records the version that was on the screen, and says so only when the answer proves it', async () => {
  const sent: { path: string; body: object }[] = [];
  const run = (reply: object, status = 200, fields: Record<string, string> = { version: '1.0' }, from = origin, state: 'ready' | 'signed-out' = 'ready') =>
    handleTermsAcceptance(post('/identity/terms/action', fields, from), origin, { getIdentity: async () => state === 'ready' ? { state, person: { id: personId, status: 'active' } } : { state },
      api: async (path, init) => { sent.push({ path, body: init.body }); return Response.json(reply, { status }); } });
  assert.equal((await run(agreed, 200, { version: '1.0' }, 'https://evil.example')).status, 403);
  assert.equal((await run(agreed, 200, { version: '1.0', extra: 'x' })).status, 400); assert.equal((await run(agreed, 200, {})).status, 400);
  assert.match((await run(agreed, 200, { version: '1.0' }, origin, 'signed-out')).headers.get('location')!, /returnTo=%2Fidentity%2Fterms/);
  assert.equal(sent.length, 0);
  assert.equal(notice(await run({ ...agreed, changed: true })), 'terms_accepted');
  assert.deepEqual(sent, [{ path: '/v1/account/terms', body: { version: '1.0', accept: true } }]);
  assert.equal(notice(await run({ ...agreed, changed: false })), 'terms_already_accepted');
  assert.equal(notice(await run({ ...waiting, changed: true })), 'terms_unavailable');
  assert.equal(notice(await run({ ...agreed, current: { ...current, version: '2.0' }, changed: true })), 'terms_unavailable');
  assert.equal(notice(await run({ error: 'terms_version_changed' }, 409)), 'terms_version_changed');
  assert.equal(notice(await run({ error: 'other' }, 503)), 'terms_unavailable');
});

test('only an application operator publishes, with the version they last saw', async () => {
  const sent: object[] = [];
  const fields = { version: '1.0', changes: 'The first\npublished terms.', previous: '', reference: 'ticket:terms' };
  const run = (reply: object, status = 200, over: Record<string, string> = {}, activateApplications = true) => handleTermsPublication(post('/admin/legal/terms/action', { ...fields, ...over }), origin, {
    getAccess: async () => ({ state: 'ready', access: { capabilities: { read: true, activateApplications } } }) as never, api: async (_path, init) => { sent.push(init.body); return Response.json(reply, { status }); } });
  assert.equal((await run(published, 200, {}, false)).status, 403);
  for (const [field, value] of [['version', 'a b'], ['changes', 'short'], ['reference', 'free text']] as const) assert.equal(notice(await run(published, 200, { [field]: value })), 'invalid_terms_version');
  assert.equal((await run(published, 200, { previous: '../x' })).status, 400); assert.equal(sent.length, 0);
  const done = await run({ ...published, changed: true });
  assert.equal(notice(done), 'terms_published'); assert.match(done.headers.get('location')!, /#terms-versions$/);
  assert.deepEqual(sent, [{ version: '1.0', changes: 'The first published terms.', previous: null, reference: 'ticket:terms' }]);
  assert.equal(notice(await run({ ...published, changed: false })), 'terms_unchanged');
  for (const code of ['stale_terms_version', 'terms_version_exists', 'legal_pages_not_hosted']) assert.equal(notice(await run({ error: code }, 409)), code);
  assert.equal(notice(await run({ error: 'terms_published' }, 500)), 'terms_publish_unavailable');
});
