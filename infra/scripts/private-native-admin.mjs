/** Consume the native response before ending the short-lived caller session. */
import assert from 'node:assert/strict';

/** Only a disposable CI realm may request full native admin access tokens.
 * Signed subject/session requirements in the actual tools remain mandatory. */
export async function prepareOwnedFullAdminFixture({ read, write }, environment = process.env) {
  assert.equal(environment.CI, 'true'); assert.equal(environment.GITHUB_ACTIONS, 'true');
  const clients = await read('/admin/realms/master/clients?clientId=admin-cli');
  assert.equal(clients.length, 1);
  const client = clients[0];
  assert.equal(client.clientId, 'admin-cli'); assert.equal(client.protocol, 'openid-connect');
  assert.equal(client.enabled, true); assert.equal(client.publicClient, true);
  assert.equal(client.serviceAccountsEnabled, false); assert.equal(client.directAccessGrantsEnabled, true);
  assert.match(client.id, /^[a-f0-9-]{36}$/i);
  assert(['true', 'false'].includes(client.attributes?.['client.use.lightweight.access.token.enabled']));
  await write('/admin/realms/master/clients/' + client.id, { ...client,
    attributes: { ...client.attributes, 'client.use.lightweight.access.token.enabled': 'false' } });
  const after = await read('/admin/realms/master/clients/' + client.id);
  assert.equal(after.attributes['client.use.lightweight.access.token.enabled'], 'false');
  assert.equal(after.clientId, client.clientId); assert.equal(after.serviceAccountsEnabled, false);
  // Native admin-cli is created directly, without ordinary default scopes.
  // Its standard basic mapper supplies the signed subject required by tools.
  const scopes = await read('/admin/realms/master/client-scopes');
  const basic = scopes.filter(scope => scope.name === 'basic' && scope.protocol === 'openid-connect');
  assert.equal(basic.length, 1); assert.match(basic[0].id, /^[a-f0-9-]{36}$/i);
  await write('/admin/realms/master/clients/' + client.id + '/default-client-scopes/' + basic[0].id, null);
  return { ownedFixtureOnly: true, fullNativeAdminAccessTokensRequested: true,
    standardBasicSubjectMapperAttached: true, liveConfigurationChanged: false };
}

export async function withNativeAdminSession({ open, request, close }, path, init = {}) {
  const session = await open();
  try {
    const response = await request(path, { ...init, headers: { authorization: 'Bearer ' + session.access_token,
      ...(init.body ? { 'content-type': 'application/json' } : {}) } });
    assert(response.ok);
    if (response.status === 201 || response.status === 204) {
      await response.body?.cancel();
      return null;
    }
    // Await here: a rejected parser must reach the enclosing catch before the
    // asynchronous logout, rather than becoming an unhandled rejection.
    return await response.json();
  } finally {
    await close(session);
  }
}
