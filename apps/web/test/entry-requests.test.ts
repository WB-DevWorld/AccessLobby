import assert from 'node:assert/strict';
import test from 'node:test';
import { accountLoginDestination, accountLoginReturn } from '../lib/auth-return';
import { entryRequestContract, entryRequestsContract, handleEntryRequest, handleEntryRequestDecline, parseEntryRequest, parseEntryRequests, personCheckCode } from '../lib/entry-requests';

const origin = 'https://accesslobby.example.test', person = 'c76d5f6b-f8f6-413b-b06b-19bfc95ff187', app = '18b72d01-8ac8-4afe-b75b-779c2ec09745';
const at = '2026-12-26T12:00:00.000Z';
const answer = (rest: object) => ({ contract: entryRequestContract, application: { clientId: 'stock-room', name: 'Stock room' }, personId: person, ...rest });
const post = (body: string, from = origin) => new Request(`${origin}/x`, { method: 'POST', headers: { origin: from, 'content-type': 'application/x-www-form-urlencoded' }, body });
const signedIn = (api: (path: string, init: { method: string; body?: object }) => Promise<Response>) => ({ hasSession: async () => true, api });

test('each state is read exactly, and an odd answer is never shown as permission to enter (ENT-001)', () => {
  for (const state of [{ state: 'can_ask' }, { state: 'closed' }, { state: 'waiting', name: 'Ama', requestedAt: at }, { state: 'declined', askAgainAt: at },
    { state: 'open', launchUrl: 'https://stock.example.org/' }, { state: 'open', launchUrl: null }]) assert.equal(parseEntryRequest(answer(state), 'stock-room')?.state, state.state);
  for (const bad of [{ state: 'let_in' }, { state: 'waiting', requestedAt: at }, { state: 'declined' }, { state: 'open', launchUrl: 'javascript:alert(1)' }, { state: 'open' }])
    assert.equal(parseEntryRequest(answer(bad), 'stock-room'), null);
  assert.equal(parseEntryRequest(answer({ state: 'can_ask' }), 'other-app'), null);
  const list = { contract: entryRequestsContract, applicationId: app, truncated: false, waiting: [{ personId: person, name: 'Ama', requestedAt: at }], letIn: [{ personId: app, name: 'Kofi' }] };
  assert.equal(parseEntryRequests(list, app)?.names.get(app), 'Kofi');
  assert.equal(parseEntryRequests({ ...list, waiting: [{ personId: person, name: '', requestedAt: at }] }, app), null);
  assert.equal(parseEntryRequests(list, person), null);
  assert.equal(personCheckCode(person), 'C76D-5F6B');
});

test('sign-in returns to the question, and to nothing that only looks like it (ENT-001)', () => {
  assert.equal(accountLoginReturn('/apps/enter/stock-room'), '/apps/enter/stock-room');
  assert.equal(accountLoginDestination('/apps/enter/stock-room'), 'your question to the app');
  for (const bad of ['/apps/enter', '/apps/enter/', '/apps/enter/Stock', '/apps/enter/stock-room/ask', '/apps/enter/stock-room?notice=asked', '/apps/enter/stock-room\n']) assert.equal(accountLoginReturn(bad), null, bad);
});

test('asking sends only the name, says "asked" only when it is confirmed, and never repeats after sign-in (ENT-001)', async () => {
  const sent: unknown[] = [];
  const ask = async (response: () => Response, body = 'name=+Ama+Mensah+') => (await handleEntryRequest(post(body), origin, 'stock-room',
    signedIn(async (path, init) => { sent.push([path, init]); return response(); }))).headers.get('location');
  assert.equal(await ask(() => Response.json(answer({ state: 'waiting', name: 'Ama Mensah', requestedAt: at }))), `${origin}/apps/enter/stock-room?notice=asked`);
  assert.deepEqual(sent, [['/v1/entry-requests/stock-room', { method: 'POST', body: { name: 'Ama Mensah' } }]]);
  assert.equal(await ask(() => Response.json({ error: 'entry_request_declined' }, { status: 409 })), `${origin}/apps/enter/stock-room?notice=entry_request_declined`);
  assert.equal(await ask(() => { throw new Error('lost'); }), `${origin}/apps/enter/stock-room?notice=unavailable`);
  assert.equal(await ask(() => Response.json({})), `${origin}/apps/enter/stock-room?notice=unavailable`);
  assert.match((await ask(() => Response.json({}, { status: 401 })))!, /notice=action_not_saved&returnTo=%2Fapps%2Fenter%2Fstock-room$/);
  const none = signedIn(async () => assert.fail('nothing is sent'));
  assert.equal((await handleEntryRequest(post('name=Ama', 'https://evil.example'), origin, 'stock-room', none)).status, 403);
  assert.equal((await handleEntryRequest(post('name=Ama&personId=1'), origin, 'stock-room', none)).status, 400);
  assert.equal((await handleEntryRequest(post('name=Ama'), origin, 'stock-room', { ...none, hasSession: async () => false })).status, 303);
});

test('a manager\'s "not now" names one person and reports what happened (ENT-001)', async () => {
  const decline = async (response: Response, body = `personId=${person}`) => handleEntryRequestDecline(post(body), origin, app, signedIn(async path => {
    assert.equal(path, `/v1/applications/${app}/entry-requests/${person}/decline`); return response; }));
  const page = `${origin}/apps/manage/${app}/grants?notice=`;
  assert.equal((await decline(Response.json({ declined: true }))).headers.get('location'), `${page}declined`);
  assert.equal((await decline(Response.json({ error: 'entry_request_not_found' }, { status: 404 }))).headers.get('location'), `${page}entry_request_not_found`);
  assert.equal((await decline(Response.json({}))).headers.get('location'), `${page}identity_unavailable`);
  assert.equal((await decline(Response.json({ error: 'application_not_found' }, { status: 404 }))).status, 404);
  assert.equal((await decline(Response.json({}), 'personId=me')).status, 400);
});
