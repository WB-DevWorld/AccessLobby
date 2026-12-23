import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { accountConnectionsApiPath, accountConnectionsContract, accountConnectionsViewPath, accountConnectionView, handleAppDisconnect, parseAccountConnections } from '../lib/account-connections';
import { parseAccountSecurityHistory, accountSecurityEventsContract } from '../lib/account-sessions';
import type { CurrentIdentityResult } from '../lib/current-identity-model';

const origin = 'https://account.example.test';
const identity: CurrentIdentityResult = { state: 'ready', person: { id: '22222222-2222-4222-8222-222222222222', status: 'active' } };
const row = { clientId: 'matlao-web', applicationName: 'Matlao', firstConnectedAt: '2026-12-01T10:00:00.000Z',
  lastSignedInAt: '2026-12-13T10:00:00.000Z', currentSessions: 2, version: 3 };
const payload = { contract: accountConnectionsContract, truncated: false, nextCursor: null, connections: [row] };
const fields = () => new URLSearchParams({ intent: 'disconnect-app', clientId: 'matlao-web', expectedVersion: '3', confirmDisconnect: 'yes' });
const request = (body: BodyInit = fields(), headers: Record<string, string> = {}) => new Request(`${origin}/apps/connected/action`, {
  method: 'POST', headers: { origin, 'content-type': 'application/x-www-form-urlencoded', ...headers }, body });

test('connected apps parsing keeps only bounded metadata and refuses the AccessLobby web itself', () => {
  assert.deepEqual(parseAccountConnections(payload), { connections: [row], nextCursor: null });
  const extra = parseAccountConnections({ ...payload, connections: [{ ...row, refreshToken: 'never-shown' }] });
  assert(!JSON.stringify(extra).includes('never-shown'));
  for (const bad of [null, { ...payload, contract: 'x' }, { ...payload, nextCursor: undefined }, { ...payload, nextCursor: '2026-12-13T10:00:00.000000Z_matlao-web' }, { ...payload, connections: [row, row] },
    { ...payload, connections: [{ ...row, clientId: 'accesslobby-web' }] }, { ...payload, connections: [{ ...row, version: 0 }] },
    { ...payload, connections: [{ ...row, currentSessions: -1 }] }, { ...payload, connections: [{ ...row, applicationName: 'x' }] }]) {
    assert.equal(parseAccountConnections(bad), null);
  }
});

test('disconnect posts the confirmed app and version once and reports the outcome', async () => {
  let calls = 0;
  const response = await handleAppDisconnect(request(), origin, { getIdentity: async () => identity, api: async (path, init) => {
    calls++; assert.equal(path, '/v1/account/connections/matlao-web/disconnect');
    assert.deepEqual(init, { method: 'POST', body: { expectedVersion: 3 } });
    return Response.json({ contract: accountConnectionsContract, clientId: 'matlao-web', disconnected: true, changed: true, sessionsEnded: 2 });
  } });
  assert.equal(calls, 1); assert.equal(response.status, 303);
  assert.equal(response.headers.get('location'), `${origin}/apps/connected?notice=disconnected`);
  const changed = await handleAppDisconnect(request(), origin, { getIdentity: async () => identity,
    api: async () => Response.json({ error: 'app_connection_changed' }, { status: 409 }) });
  assert.equal(changed.headers.get('location'), `${origin}/apps/connected?notice=app_connection_changed`);
  const uncertain = await handleAppDisconnect(request(), origin, { getIdentity: async () => identity, api: async () => { throw new Error('reset'); } });
  assert.equal(uncertain.headers.get('location'), `${origin}/apps/connected?notice=unavailable`);
});

test('disconnect refuses cross-origin, unconfirmed, malformed and signed-out requests before calling the API', async () => {
  const api = async () => { throw new Error('must not call'); };
  assert.equal((await handleAppDisconnect(request(fields(), { origin: 'https://attacker.invalid' }), origin, { getIdentity: async () => identity, api })).status, 403);
  for (const change of [(f: URLSearchParams) => f.delete('confirmDisconnect'), (f: URLSearchParams) => f.set('clientId', 'accesslobby-web'),
    (f: URLSearchParams) => f.set('expectedVersion', '0'), (f: URLSearchParams) => f.set('intent', 'delete-app'), (f: URLSearchParams) => f.append('extra', '1')]) {
    const body = fields(); change(body);
    assert.equal((await handleAppDisconnect(request(body), origin, { getIdentity: async () => identity, api })).status, 400);
  }
  const signedOut = await handleAppDisconnect(request(), origin, { getIdentity: async () => ({ state: 'signed-out' }), api });
  assert.equal(signedOut.status, 303); assert.match(signedOut.headers.get('location')!, /\/auth\/login/);
});

test('history shows disconnections, which may end no session', () => {
  const event = { id: '11111111-1111-4111-8111-111111111111', action: 'app_disconnected', clientId: 'matlao-web', applicationName: 'Matlao',
    occurredAt: '2026-12-13T10:00:00.000Z', receiptCount: 0 };
  assert.equal(parseAccountSecurityHistory({ contract: accountSecurityEventsContract, events: [event], nextCursor: null })?.events[0]?.action, 'app_disconnected');
  assert.equal(parseAccountSecurityHistory({ contract: accountSecurityEventsContract, events: [{ ...event, action: 'app_session_ended' }], nextCursor: null }), null);
});

test('the connected apps page explains disconnect versus deleting in an app, and is linked from the account', () => {
  const page = readFileSync(new URL('../app/apps/connected/page.tsx', import.meta.url), 'utf8');
  assert.match(page, /Your data in \{label\} stays there/);
  assert.match(page, /you start with a new, empty account there/);
  assert.match(page, /Neither one deletes your AccessLobby account/);
  assert.match(page, /No connected apps yet/);
  assert.match(page, /could not be checked/);
  assert.match(readFileSync(new URL('../app/identity/page.tsx', import.meta.url), 'utf8'), /href="\/apps\/connected"/);
  assert.match(readFileSync(new URL('../app/apps/page.tsx', import.meta.url), 'utf8'), /href="\/apps\/connected"/);
});

test('a full page carries a cursor for its own last app, and links keep the search', () => {
  const rows = Array.from({ length: 25 }, (_, index) => ({ ...row, clientId: `app-${index}` }));
  const nextCursor = '2026-12-13T10:00:00.000001Z_app-24';
  assert.equal(parseAccountConnections({ ...payload, connections: rows, nextCursor })?.nextCursor, nextCursor);
  assert.equal(parseAccountConnections({ ...payload, connections: rows, nextCursor: '2026-12-13T10:00:00.000001Z_app-3' }), null);
  assert.equal(parseAccountConnections({ ...payload, connections: [...rows, row] }), null);
  const view = accountConnectionView(' Mat & lao ', nextCursor)!;
  assert.deepEqual(view, { q: 'Mat & lao', after: nextCursor });
  assert.equal(accountConnectionsViewPath(view), `/apps/connected?q=Mat+%26+lao&after=${encodeURIComponent(nextCursor)}`);
  assert.equal(accountConnectionsApiPath({ q: '' }), '/v1/account/connections');
  for (const [q, after] of [['x'.repeat(81), undefined], [['a'], undefined], ['', 'https://attacker.invalid'], ['', ['a']]]) {
    assert.equal(accountConnectionView(q, after), null);
  }
});

test('the page never promises an immediate sign-out everywhere or a sign-in date it does not have', () => {
  const page = readFileSync(new URL('../app/apps/connected/page.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(page, /everywhere|Last signed in/);
  assert.match(page, /when it next checks with AccessLobby/);
});
