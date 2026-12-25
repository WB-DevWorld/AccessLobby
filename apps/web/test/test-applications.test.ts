import assert from 'node:assert/strict';
import { test } from 'node:test';
import { handleTestApplicationChange, parseTestApplications, testApplicationSettings, testApplicationsContract } from '../lib/test-applications';

const id = '11111111-1111-4111-8111-111111111111', origin = 'https://accesslobby.example.test';
const app = { id, clientId: 'test-0123456789abcdef', name: 'Orders (test)', redirectUri: 'http://localhost:3000/callback', logoutUri: 'http://localhost:3000/', createdAt: '2026-12-25T10:00:00.000Z', state: 'ready' };

test('TST-001: only complete answers about local addresses are shown', () => {
  const answer = { contract: testApplicationsContract, limit: 5, tests: [app] }, read = parseTestApplications(answer);
  assert.equal(read?.tests[0]?.clientId, app.clientId);
  assert.match(testApplicationSettings(read!.tests[0]!, { issuer: 'https://iam.example.test/realms/x', api: 'https://api.example.test' }), /^OIDC_ISSUER=.*\nOIDC_CLIENT_ID=test-0123456789abcdef\n/);
  for (const change of [{ redirectUri: 'https://evil.example.test/' }, { redirectUri: 'http://localhost.example.test/' }, { state: 'live' }, { id: 'x' }]) {
    assert.equal(parseTestApplications({ ...answer, tests: [{ ...app, ...change }] }), null, JSON.stringify(change));
  }
  assert.equal(parseTestApplications({ ...answer, contract: 'other' }), null);
});

test('TST-001: the form sends one exact change and reports what happened', async () => {
  const calls: unknown[] = [];
  const send = async (body: Record<string, string>, reply: () => Response = () => Response.json({ contract: testApplicationsContract }), from = origin, signedIn = true) =>
    handleTestApplicationChange(new Request(`${origin}/apps/manage/tests/action`, { method: 'POST', headers: { origin: from, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body) }),
      origin, { hasSession: async () => signedIn, api: async (path, init) => { calls.push([path, init.body]); return reply(); } });
  const make = { intent: 'create', name: ' Orders ', redirectUri: app.redirectUri }, notice = (response: Response) => new URL(response.headers.get('location')!).searchParams.get('notice');
  assert.equal(notice(await send(make)), 'created');
  assert.equal(notice(await send({ intent: 'end', applicationId: id })), 'ended');
  assert.deepEqual(calls, [['/v1/application-tests', { name: 'Orders', redirectUri: app.redirectUri }], [`/v1/application-tests/${id}/end`, {}]]);
  assert.equal(notice(await send(make, () => Response.json({ error: 'test_address_not_local' }, { status: 400 }))), 'test_address_not_local');
  assert.equal(notice(await send(make, () => Response.json({ error: 'created' }, { status: 500 }))), 'unavailable', 'an error is never shown as success');
  const before = calls.length;
  assert.equal((await send(make, undefined, 'https://other.example.test')).status, 403);
  assert.equal((await send({ ...make, extra: '1' })).status, 400);
  await send(make, undefined, origin, false);
  assert.equal(calls.length, before);
});
