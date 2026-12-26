/** CI only: prove a disposable, reconciled Keycloak refuses a used refresh token. */
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';

if (process.env.CI !== 'true') throw new Error('CI-only disposable IAM check');
const { IAM_SMOKE_TOKEN: admin } = process.env;
if (!admin) throw new Error('CI-only IAM token required');
const base = process.env.IAM_SMOKE_URL ?? 'http://127.0.0.1:8080';
if (!['127.0.0.1', 'localhost'].includes(new URL(base).hostname)) throw new Error('Loopback IAM required');
const realm = 'accesslobby-first-party';
const suffix = randomUUID();
// The email address is the username (REG-002).
const username = `ci-rotation-${suffix}@example.test`, password = randomBytes(24).toString('base64url');

async function adminCall(path, method = 'GET', body) {
  const response = await fetch(`${base}/admin/realms/${realm}${path}`, { method, redirect: 'error',
    headers: { authorization: `Bearer ${admin}`, 'content-type': 'application/json' },
    body: body && JSON.stringify(body), signal: AbortSignal.timeout(15000) });
  assert(response.ok, `admin ${method} ${path.split('/')[1]}: HTTP ${response.status}`);
  return response;
}
const createdId = response => response.headers.get('location').split('/').at(-1);

async function token(client, fields) {
  const response = await fetch(`${base}/realms/${realm}/protocol/openid-connect/token`, { method: 'POST',
    redirect: 'error', signal: AbortSignal.timeout(15000), body: new URLSearchParams({
      client_id: client.clientId, ...(client.secret ? { client_secret: client.secret } : {}), ...fields }) });
  return { status: response.status, data: await response.json() };
}
const signIn = client => token(client, { grant_type: 'password', username, password, scope: 'openid' });
const renew = (client, refresh) => token(client, { grant_type: 'refresh_token', refresh_token: refresh });

const policy = await (await adminCall('')).json();
assert.equal(policy.revokeRefreshToken, true); assert.equal(policy.refreshTokenMaxReuse, 0);

const cleanup = [];
try {
  const user = createdId(await adminCall('/users', 'POST', { username, enabled: true, emailVerified: true,
    email: username, firstName: 'CI', lastName: 'Rotation',
    credentials: [{ type: 'password', value: password, temporary: false }] }));
  cleanup.push(`/users/${user}`);
  // Direct grants exist only on these throwaway clients, to obtain a session without a browser.
  for (const publicClient of [true, false]) {
    const client = { clientId: `ci-rotation-${publicClient ? 'public' : 'confidential'}-${suffix}`,
      secret: publicClient ? undefined : randomBytes(32).toString('base64url') };
    cleanup.push(`/clients/${createdId(await adminCall('/clients', 'POST', { clientId: client.clientId, enabled: true,
      protocol: 'openid-connect', publicClient, secret: client.secret, standardFlowEnabled: false,
      directAccessGrantsEnabled: true, serviceAccountsEnabled: false }))}`);

    const first = await signIn(client);
    assert.equal(first.status, 200);
    const second = await renew(client, first.data.refresh_token);
    assert.equal(second.status, 200, 'an unused refresh token renews');
    assert.notEqual(second.data.refresh_token, first.data.refresh_token, 'renewal replaces the refresh token');
    const third = await renew(client, second.data.refresh_token);
    assert.equal(third.status, 200, 'the replacement renews again');

    const replay = await renew(client, first.data.refresh_token);
    assert.equal(replay.status, 400, 'a used refresh token is refused');
    assert.equal(replay.data.error, 'invalid_grant');
    assert.equal(replay.data.access_token, undefined); assert.equal(replay.data.refresh_token, undefined);
    const afterReplay = await renew(client, third.data.refresh_token);
    console.info(JSON.stringify({ client: publicClient ? 'public' : 'confidential', replay: replay.data.error,
      currentTokenAfterReplay: afterReplay.status, detail: afterReplay.data.error_description }));

    if (!publicClient) {
      const session = await signIn(client);
      const unauthenticated = await renew({ clientId: client.clientId }, session.data.refresh_token);
      assert(unauthenticated.status === 400 || unauthenticated.status === 401);
      assert.equal(unauthenticated.data.access_token, undefined, 'renewal needs the client secret');
    }
  }
} finally {
  for (const path of cleanup.reverse()) await adminCall(path, 'DELETE');
}
console.info('Disposable Keycloak: single-use refresh tokens verified for public and confidential clients');
