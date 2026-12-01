import assert from 'node:assert/strict';
import test from 'node:test';
import { accountSessionFilters, accountSessionViewPath } from '../lib/account-session-query';
import { accountSessionsPath, handleAccountSessionEnd } from '../lib/account-sessions';

const id = '11111111-1111-4111-8111-111111111111';
test('session filters carry through bounded API and page links without choosing another destination', () => {
  const filters = accountSessionFilters('  Stock %_\\  ', 'current')!;
  const api = new URL(accountSessionsPath(id.toUpperCase(), filters)!, 'https://api.example.test');
  assert.equal(api.pathname, '/v1/account/sessions'); assert.equal(api.searchParams.get('after'), id);
  assert.equal(api.searchParams.get('q'), 'Stock %_\\'); assert.equal(api.searchParams.get('browser'), 'current');
  const page = new URL(accountSessionViewPath(filters, id)!, 'https://web.example.test');
  assert.equal(page.pathname, '/security'); assert.equal(page.searchParams.get('q'), filters.q); assert.equal(page.searchParams.get('after'), id);
  assert.equal(accountSessionViewPath({ q: '', browser: 'all' }), '/security');
  for (const [q, browser] of [[[], 'all'], ['a'.repeat(81), 'all'], ['line\nbreak', 'all'], ['', ['current']], ['', 'other']]) {
    assert.equal(accountSessionFilters(q, browser), null);
  }
});

test('confirmed ending preserves validated filters but restarts pagination and sends only the existing command', async () => {
  const origin = 'https://web.example.test', expectedState = 'a'.repeat(64);
  const fields = new URLSearchParams({ intent: 'end-recorded-session', handle: id, expectedState, confirmEnd: 'yes', q: 'Stock %_', browser: 'current' });
  const request = (body: URLSearchParams) => new Request(origin + '/security/action', { method: 'POST',
    headers: { origin, 'content-type': 'application/x-www-form-urlencoded' }, body });
  let calls = 0;
  const dependencies = { getIdentity: async () => ({ state: 'ready' as const, person: { id, status: 'active' as const } }),
    api: async (path: string, init: { method: string; body: object }) => {
      calls++; assert.equal(path, `/v1/account/sessions/${id}/end`); assert.deepEqual(init.body, { expectedState });
      return Response.json({ contract: 'accesslobby.account-sessions.v0.1', handle: id, ended: true, changed: true });
    } };
  const response = await handleAccountSessionEnd(request(fields), origin, dependencies);
  const target = new URL(response.headers.get('location')!);
  assert.equal(response.status, 303); assert.equal(target.pathname, '/security'); assert.equal(target.searchParams.get('q'), 'Stock %_');
  assert.equal(target.searchParams.get('browser'), 'current'); assert.equal(target.searchParams.get('notice'), 'ended');
  assert.equal(target.searchParams.has('after'), false); assert.equal(calls, 1);
  for (const [key, value] of [['q', 'a'.repeat(81)], ['browser', 'other'], ['returnTo', 'https://attacker.example']]) {
    const invalid = new URLSearchParams(fields); invalid.set(key!, value!);
    assert.equal((await handleAccountSessionEnd(request(invalid), origin, dependencies)).status, 400);
  }
  const repeated = new URLSearchParams(fields); repeated.append('q', 'second');
  assert.equal((await handleAccountSessionEnd(request(repeated), origin, dependencies)).status, 400); assert.equal(calls, 1);
});
