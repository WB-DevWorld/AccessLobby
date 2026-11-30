import test from 'node:test';
import assert from 'node:assert/strict';
import { withNativeAdminSession, prepareOwnedFullAdminFixture } from './private-native-admin.mjs';

test('full-token setup is CI-only and changes only the owned native client representation', async () => {
  const client = { id: '11111111-1111-4111-8111-111111111111', clientId: 'admin-cli', protocol: 'openid-connect',
    enabled: true, publicClient: true, serviceAccountsEnabled: false, directAccessGrantsEnabled: true,
    attributes: { 'client.use.lightweight.access.token.enabled': 'true', preserved: 'owned-fixture-setting' } };
  let state = structuredClone(client), writes = 0;
  const native = { read: async path => path.endsWith('/client-scopes') ? [
    { id: '22222222-2222-4222-8222-222222222222', name: 'basic', protocol: 'openid-connect' }
  ] : path.includes('?') ? [state] : state,
    write: async (path, value) => { writes++; if (!path.includes('/default-client-scopes/')) state = value; else assert.equal(value, null); } };
  await assert.rejects(prepareOwnedFullAdminFixture(native, {})); assert.equal(writes, 0);
  const result = await prepareOwnedFullAdminFixture(native, { CI: 'true', GITHUB_ACTIONS: 'true' });
  assert.equal(writes, 2); assert.equal(result.ownedFixtureOnly, true); assert.equal(result.liveConfigurationChanged, false);
  assert.equal(result.standardBasicSubjectMapperAttached, true);
  assert.deepEqual(state, { ...client, attributes: { ...client.attributes, 'client.use.lightweight.access.token.enabled': 'false' } });
  await assert.rejects(prepareOwnedFullAdminFixture({ ...native, read: async () => [{ ...client, serviceAccountsEnabled: true }] },
    { CI: 'true', GITHUB_ACTIONS: 'true' })); assert.equal(writes, 2);
  await assert.rejects(prepareOwnedFullAdminFixture({ ...native, read: async () => [{ ...client,
    attributes: { 'use.lightweight.access.token.enabled': 'false' } }] },
    { CI: 'true', GITHUB_ACTIONS: 'true' })); assert.equal(writes, 2);
});

test('native creation and deletion responses have no JSON body and still end their session', async () => {
  for (const status of [201, 204]) {
    let closed = false;
    const value = await withNativeAdminSession({ open: async () => ({ access_token: 'owned-test-token' }),
      request: async (_path, init) => {
        assert.equal(init.headers.authorization, 'Bearer owned-test-token');
        assert.equal(init.headers['content-type'], 'application/json');
        return new Response(null, { status });
      }, close: async () => { closed = true; } }, '/owned-fixture', { method: 'POST', body: '{}' });
    assert.equal(value, null); assert.equal(closed, true);
  }
});

test('malformed native JSON is handled before asynchronous session cleanup', async () => {
  const order = [];
  await assert.rejects(withNativeAdminSession({ open: async () => ({ access_token: 'owned-test-token' }),
    request: async () => ({ ok: true, status: 200, json: async () => { order.push('parse'); throw new SyntaxError('owned malformed response'); } }),
    close: async () => { await new Promise(done => setTimeout(done, 20)); order.push('close'); } }, '/owned-fixture'), SyntaxError);
  assert.deepEqual(order, ['parse', 'close']);
});

test('native response body finishes before logout and HTTP denial still cleans up', async () => {
  const order = [];
  const transport = { open: async () => ({ access_token: 'owned-test-token' }),
    request: async () => ({ ok: true, status: 200, json: async () => {
      await new Promise(done => setTimeout(done, 10)); order.push('body'); return { observed: true };
    } }), close: async () => { order.push('logout'); } };
  assert.deepEqual(await withNativeAdminSession(transport, '/owned-fixture'), { observed: true });
  assert.deepEqual(order, ['body', 'logout']);
  order.length = 0;
  await assert.rejects(withNativeAdminSession({ ...transport, request: async () => new Response(null, { status: 403 }) }, '/owned-fixture'));
  assert.deepEqual(order, ['logout']);
});
