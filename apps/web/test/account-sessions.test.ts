import assert from 'node:assert/strict';
import { test } from 'node:test';
import { accountSessionsContract, accountSessionsPath, handleAccountSessionEnd, parseAccountSessions,
  accountSecurityEventsContract, accountSecurityEventsPath, parseAccountSecurityHistory } from '../lib/account-sessions';
import type { CurrentIdentityResult } from '../lib/current-identity-model';

const origin = 'https://account.example.test';
const handle = '11111111-1111-4111-8111-111111111111';
const person = '22222222-2222-4222-8222-222222222222';
const expectedState = 'a'.repeat(64);
const row = { handle, clientId: 'recorded-app', applicationName: 'Recorded app', createdAt: '2026-11-28T10:00:00.000Z',
  expiresAt: '2026-11-28T10:05:00.000Z', receiptCount: 2, expectedState, currentBrowser: true, signIn: 'b'.repeat(64) };
const payload = { contract: accountSessionsContract, sessions: [row], nextCursor: null };
const identity: CurrentIdentityResult = { state: 'ready', person: { id: person, status: 'active' } };
const fields = () => new URLSearchParams({ intent: 'end-recorded-session', handle, expectedState, confirmEnd: 'yes' });
const request = (body: BodyInit = fields(), headers: Record<string, string> = {}, method = 'POST') => new Request(`${origin}/security/action`, {
  method, headers: { origin, 'content-type': 'application/x-www-form-urlencoded', ...headers }, ...(method === 'POST' ? { body } : {}),
});

test('recorded-session parsing accepts only bounded safe metadata and generates account-only cursors', () => {
  assert.deepEqual(parseAccountSessions(payload), { sessions: [row], nextCursor: null });
  const parsed = parseAccountSessions({ ...payload, sessions: [{ ...row, rawSid: 'never-return', accessToken: 'also-private' }] });
  assert(!JSON.stringify(parsed).includes('never-return')); assert(!JSON.stringify(parsed).includes('also-private'));
  for (const value of [null, [], { ...payload, contract: 'accesslobby.admin.v0.1' }, { ...payload, nextCursor: 'evil?token=secret' },
    { ...payload, sessions: Array.from({ length: 26 }, () => row) }, { ...payload, sessions: [row, { ...row, handle: handle.toUpperCase() }] }]) {
    assert.equal(parseAccountSessions(value), null);
  }
  for (const bad of [{ ...row, currentBrowser: 'yes' }, { ...row, expectedState: 'token' }, { ...row, handle: 'sid-123' },
    { ...row, applicationName: 'Bad\nname' }, { ...row, clientId: 'app?token=private' }, { ...row, receiptCount: -1 },
    { ...row, createdAt: 'yesterday' }, { ...row, expiresAt: '' }]) {
    assert.equal(parseAccountSessions({ ...payload, sessions: [bad] }), null);
  }
  assert.equal(accountSessionsPath(undefined), '/v1/account/sessions');
  assert.equal(accountSessionsPath(handle.toUpperCase()), `/v1/account/sessions?after=${handle}`);
  for (const value of ['', null, [], 'https://foreign.invalid', '0 OR 1=1']) assert.equal(accountSessionsPath(value), null);
});

test('recorded-session continuation follows only a full inspected page after its requested anchor', () => {
  const rows = Array.from({ length: 25 }, (_, index) => ({ ...row,
    handle: `00000000-0000-4000-8000-${(index + 1).toString(16).padStart(12, '0')}` }));
  const full = { ...payload, sessions: rows, nextCursor: rows.at(-1)!.handle };
  assert.deepEqual(parseAccountSessions(full), { sessions: rows, nextCursor: full.nextCursor });
  for (const value of [{ ...payload, sessions: [], nextCursor: handle }, { ...payload, nextCursor: handle },
    { ...full, nextCursor: person }, { ...full, nextCursor: rows[0]!.handle },
    { ...full, sessions: [...rows].reverse(), nextCursor: rows[0]!.handle }]) {
    assert.equal(parseAccountSessions(value), null, 'An uninspected or repeated cursor must not become a navigation link');
  }
  const previous = rows[3]!.handle;
  assert.equal(parseAccountSessions(full, previous), null, 'A response must not replay rows at or before the requested cursor');
  const following = rows.slice(4);
  assert.deepEqual(parseAccountSessions({ ...payload, sessions: following }, previous), { sessions: following, nextCursor: null });
  assert.equal(parseAccountSessions(payload, 'not-an-id'), null);
  const upper = { ...row, handle: 'abcdefab-abcd-4abc-8abc-abcdefabcdef'.toUpperCase() };
  assert.equal(parseAccountSessions({ ...payload, sessions: [upper] }), null);
});

test('an ordinary signed-in person can end a confirmed own record without requesting a person or operator grant', async () => {
  let calls = 0;
  const response = await handleAccountSessionEnd(request(), origin, { getIdentity: async () => identity,
    api: async (path, init) => {
      calls++; assert.equal(path, `/v1/account/sessions/${handle}/end`);
      assert.deepEqual(init, { method: 'POST', body: { expectedState } });
      return Response.json({ contract: accountSessionsContract, handle, ended: true, changed: true, receiptCount: 2 });
    } });
  assert.equal(calls, 1); assert.equal(response.status, 303);
  assert.equal(response.headers.get('location'), `${origin}/security?notice=ended`);
  assert.match(response.headers.get('cache-control')!, /private.*no-store/);
  const uppercase = fields(); uppercase.set('handle', handle.toUpperCase());
  const unchanged = await handleAccountSessionEnd(request(uppercase), origin, { getIdentity: async () => identity,
    api: async () => Response.json({ contract: accountSessionsContract, handle, ended: true, changed: false, receiptCount: 2 }) });
  assert.equal(unchanged.headers.get('location'), `${origin}/security?notice=unchanged`);
});

test('same-origin and fresh account checks precede any recorded-session mutation', async () => {
  let calls = 0;
  const api = async () => { calls++; throw new Error('must not call'); };
  for (const originValue of ['https://attacker.invalid', 'null', '']) {
    const result = await handleAccountSessionEnd(request(fields(), { origin: originValue }), origin, { getIdentity: async () => identity, api });
    assert.equal(result.status, 403);
  }
  const get = await handleAccountSessionEnd(request(fields(), {}, 'GET'), origin, { getIdentity: async () => identity, api });
  assert.equal(get.status, 405);
  for (const state of ['signed-out', 'restricted', 'unavailable'] as const) {
    const result = await handleAccountSessionEnd(request(), origin, { getIdentity: async () => ({ state }), api });
    assert.equal(result.status, state === 'signed-out' ? 303 : state === 'restricted' ? 403 : 503);
    if (state === 'signed-out') assert.equal(result.headers.get('location'), `${origin}/auth/login?returnTo=%2Fsecurity`);
  }
  const unavailable = await handleAccountSessionEnd(request(), origin, { getIdentity: async () => { throw new Error('unavailable'); }, api });
  assert.equal(unavailable.status, 503); assert.equal(calls, 0);
});

test('confirmation, exact fields and bounded form decoding prevent authority or redirect injection', async () => {
  let calls = 0;
  const dependencies = { getIdentity: async () => identity, api: async () => { calls++; throw new Error('must not call'); } };
  const invalid: URLSearchParams[] = [];
  for (const key of ['intent', 'handle', 'expectedState', 'confirmEnd']) { const form = fields(); form.delete(key); invalid.push(form); }
  for (const key of ['intent', 'handle', 'expectedState', 'confirmEnd']) { const form = fields(); form.append(key, form.get(key)!); invalid.push(form); }
  for (const [key, value] of [['personId', person], ['sid', 'private-session'], ['returnTo', 'https://attacker.invalid'], ['__proto__', 'attack'],
    ['handle', 'sid-instead-of-handle'], ['expectedState', 'invalid'], ['confirmEnd', 'no'], ['intent', 'end-all-sessions']]) {
    const form = fields(); form.set(key, value!); invalid.push(form);
  }
  for (const form of invalid) {
    const response = await handleAccountSessionEnd(request(form), origin, dependencies);
    assert.equal(response.status, 400);
  }
  for (const type of ['application/json', 'multipart/form-data; boundary=test', 'text/plain']) {
    const response = await handleAccountSessionEnd(request(fields(), { 'content-type': type }), origin, dependencies);
    assert.equal(response.status, 400);
  }
  assert.equal((await handleAccountSessionEnd(request('x'.repeat(4097)), origin, dependencies)).status, 400);
  assert.equal((await handleAccountSessionEnd(request(new Uint8Array([0xc3, 0x28])), origin, dependencies)).status, 400);
  assert.equal(calls, 0);
});

test('uncertain or unauthorized API replies never become a successful ending or a reflected error', async () => {
  for (const response of [Response.json({ contract: accountSessionsContract, handle: person, ended: true, changed: true }),
    Response.json({ contract: 'wrong', handle, ended: true, changed: true }), Response.json({ contract: accountSessionsContract, handle, ended: true, changed: 'yes' }),
    Response.json({ error: 'ended' }, { status: 500 }), Response.json({ error: 'unchanged' }, { status: 400 }),
    Response.json({ error: 'app_session_not_found' }, { status: 500 }),
    Response.json({ error: 'secret-token-value' }, { status: 500 }), new Response('not json', { status: 200 })]) {
    const result = await handleAccountSessionEnd(request(), origin, { getIdentity: async () => identity, api: async () => response });
    assert.equal(result.headers.get('location'), `${origin}/security?notice=unavailable`);
  }
  const failed = await handleAccountSessionEnd(request(), origin, { getIdentity: async () => identity, api: async () => { throw new Error('unknown outcome'); } });
  assert.equal(failed.headers.get('location'), `${origin}/security?notice=unavailable`);
  const stale = await handleAccountSessionEnd(request(), origin, { getIdentity: async () => identity,
    api: async () => Response.json({ error: 'app_session_snapshot_changed' }, { status: 409 }) });
  assert.equal(stale.headers.get('location'), `${origin}/security?notice=app_session_snapshot_changed`);
  const expired = await handleAccountSessionEnd(request(), origin, { getIdentity: async () => identity, api: async () => new Response(null, { status: 401 }) });
  assert.equal(expired.headers.get('location'), `${origin}/auth/login?returnTo=%2Fsecurity`);
  const denied = await handleAccountSessionEnd(request(), origin, { getIdentity: async () => identity, api: async () => new Response(null, { status: 403 }) });
  assert.equal(denied.status, 403); assert.match(await denied.text(), /<h1>You cannot make this change<\/h1>/);
});

test('personal history models reject widened scope, invalid rows and non-opaque cursors', () => {
  const event = { id: handle, action: 'app_session_ended', clientId: 'recorded-app', applicationName: 'Recorded app',
    occurredAt: '2026-11-28T11:00:00.000Z', receiptCount: 2 };
  const value = { contract: accountSecurityEventsContract, events: [event], nextCursor: null };
  assert.deepEqual(parseAccountSecurityHistory(value), { events: [event], nextCursor: null });
  const narrowed = parseAccountSecurityHistory({ ...value, events: [{ ...event, sid: 'private-sid', receipt: 'private-capability', personId: person }] });
  for (const secret of ['private-sid', 'private-capability', person]) assert(!JSON.stringify(narrowed).includes(secret));
  for (const bad of [null, [], { ...value, contract: 'accesslobby.admin.v0.1' }, { ...value, nextCursor: '123' },
    { ...value, events: Array.from({ length: 26 }, () => event) }, { ...value, events: [event, event] }]) {
    assert.equal(parseAccountSecurityHistory(bad), null);
  }
  for (const badEvent of [{ ...event, id: '1' }, { ...event, action: 'password_changed' }, { ...event, receiptCount: 0 },
    { ...event, applicationName: '<bad\nname>' }, { ...event, occurredAt: 'yesterday' }, { ...event, clientId: 'app?token=value' }]) {
    assert.equal(parseAccountSecurityHistory({ ...value, events: [badEvent] }), null);
  }
  assert.equal(accountSecurityEventsPath(undefined), '/v1/account/security-events');
  assert.equal(accountSecurityEventsPath(handle.toUpperCase()), `/v1/account/security-events?after=${handle}`);
  for (const after of [null, [], '', '123', 'https://foreign.invalid', '0 OR 1=1']) assert.equal(accountSecurityEventsPath(after), null);
});

test('session history continuation is the last inspected event and never repeats its requested anchor', () => {
  const events = Array.from({ length: 25 }, (_, index) => ({ id: `00000000-0000-4000-8000-${(25 - index).toString(16).padStart(12, '0')}`,
    action: 'app_session_ended', clientId: 'recorded-app', applicationName: 'Recorded app',
    occurredAt: '2026-11-28T11:00:00.000Z', receiptCount: 1 }));
  const full = { contract: accountSecurityEventsContract, events, nextCursor: events.at(-1)!.id };
  assert.deepEqual(parseAccountSecurityHistory(full), { events, nextCursor: full.nextCursor });
  for (const value of [{ ...full, events: [] }, { ...full, events: events.slice(0, 1) },
    { ...full, nextCursor: person }, { ...full, nextCursor: events[0]!.id }]) {
    assert.equal(parseAccountSecurityHistory(value), null, 'History must not accept a cursor outside the full page just inspected');
  }
  assert.equal(parseAccountSecurityHistory({ ...full, nextCursor: null }, events[3]!.id), null);
  assert.deepEqual(parseAccountSecurityHistory({ ...full, events: events.slice(4), nextCursor: null }, events[3]!.id),
    { events: events.slice(4), nextCursor: null });
  assert.equal(parseAccountSecurityHistory(full, 'not-an-id'), null);
});

test('an accepted-but-incomplete recorded-session reply cannot claim that the session ended', async () => {
  for (const status of [201, 202, 206]) {
    const result = await handleAccountSessionEnd(request(), origin, { getIdentity: async () => identity,
      api: async () => Response.json({ contract: accountSessionsContract, handle, ended: true, changed: true, receiptCount: 2 }, { status }) });
    assert.equal(result.headers.get('location'), `${origin}/security?notice=unavailable`);
  }
});
