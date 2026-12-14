import assert from 'node:assert/strict';
import test from 'node:test';
import { accountDevicesContract, handleOtherDevicesSignOut } from '../lib/account-devices';
import { parseAccountSecurityHistory } from '../lib/account-sessions';
import type { CurrentIdentityResult } from '../lib/current-identity-model';

const origin = 'https://accounts.example.test';
const identity: CurrentIdentityResult = { state: 'ready', person: { id: '11111111-1111-4111-8111-111111111111', status: 'active' } } as CurrentIdentityResult;
const form = 'intent=sign-out-other-devices&confirmOthers=yes';
const request = (body: string | undefined = form, headers: Record<string, string> = {}, method = 'POST') => new Request(`${origin}/security/devices/action`,
  { method, headers: { origin, 'content-type': 'application/x-www-form-urlencoded', ...headers }, ...(method === 'POST' ? { body } : {}) });
const done = async () => Response.json({ contract: accountDevicesContract, othersEnded: true, receiptCount: 3 });

test('a confirmed request asks the API without naming any session and reports only a confirmed result', async () => {
  let calls = 0;
  const response = await handleOtherDevicesSignOut(request(), origin, { getIdentity: async () => identity,
    api: async (path, init) => { calls++; assert.equal(path, '/v1/account/devices/end-others'); assert.deepEqual(init, { method: 'POST', body: {} }); return done(); } });
  assert.equal(calls, 1); assert.equal(response.status, 303);
  assert.equal(response.headers.get('location'), `${origin}/security?notice=others_ended`);
  assert.match(response.headers.get('cache-control')!, /private.*no-store/);
});

test('uncertain replies are never shown as done', async () => {
  for (const api of [async () => new Response('x', { status: 200 }), async () => Response.json({ contract: 'other', othersEnded: true }),
    async () => Response.json({ contract: accountDevicesContract, othersEnded: 'yes' }), async () => Response.json({ error: 'identity_unavailable' }, { status: 503 }),
    async () => { throw new Error('timeout'); }]) {
    const response = await handleOtherDevicesSignOut(request(), origin, { getIdentity: async () => identity, api });
    assert.equal(response.headers.get('location'), `${origin}/security?notice=others_unconfirmed`);
  }
  const expired = await handleOtherDevicesSignOut(request(), origin, { getIdentity: async () => identity, api: async () => new Response(null, { status: 401 }) });
  assert.equal(expired.headers.get('location'), `${origin}/auth/login?returnTo=%2Fsecurity`);
});

test('foreign origins, missing confirmation, extra fields and signed-out people never reach the API', async () => {
  const api = async () => { throw new Error('must not call'); };
  const run = (value: Request, state: CurrentIdentityResult = identity) => handleOtherDevicesSignOut(value, origin, { getIdentity: async () => state, api });
  for (const value of ['https://attacker.invalid', 'null', '']) assert.equal((await run(request(form, { origin: value }))).status, 403);
  assert.equal((await run(request(undefined, {}, 'GET'))).status, 405);
  for (const body of ['intent=sign-out-other-devices', 'confirmOthers=yes', `${form}&sid=other`, `${form}&confirmOthers=yes`,
    'intent=sign-out-other-devices&confirmOthers=no', 'x'.repeat(2000)]) assert.equal((await run(request(body))).status, 400);
  assert.equal((await run(request(form, { 'content-type': 'application/json' }))).status, 400);
  assert.equal((await run(request(), { state: 'signed-out' } as CurrentIdentityResult)).headers.get('location'), `${origin}/auth/login?returnTo=%2Fsecurity`);
  assert.equal((await run(request(), { state: 'restricted' } as CurrentIdentityResult)).status, 403);
  assert.equal((await run(request(), { state: 'unavailable' } as CurrentIdentityResult)).status, 503);
});

test('history accepts a device sign-out that found no recorded app session', () => {
  const event = { id: '22222222-2222-4222-8222-222222222222', action: 'other_devices_signed_out', clientId: 'accesslobby-web',
    applicationName: null, occurredAt: '2026-12-13T20:00:00.000Z', receiptCount: 0 };
  const value = { contract: 'accesslobby.account-security-events.v0.1', events: [event], nextCursor: null };
  assert.equal(parseAccountSecurityHistory(value)?.events[0]?.action, 'other_devices_signed_out');
  assert.equal(parseAccountSecurityHistory({ ...value, events: [{ ...event, action: 'app_session_ended' }] }), null);
});
