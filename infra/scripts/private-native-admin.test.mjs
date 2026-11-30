import test from 'node:test';
import assert from 'node:assert/strict';
import { withNativeAdminSession } from './private-native-admin.mjs';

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
