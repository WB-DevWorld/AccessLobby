/** CI only: moving an app's client to a new address on a disposable real
 * Keycloak (CHG-001). The sign-in page itself shows which address is accepted. */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { moveClient } from '../dist/application-change-worker.js';
import { reconcileClient, representation } from '../dist/provision-app.js';
import { disableIamClient } from '../dist/suspend-app.js';

const token = process.env.IAM_SMOKE_TOKEN;
if (!token || process.env.CI !== 'true') throw new Error('CI-only IAM token required');
const base = 'http://127.0.0.1:8080', realm = 'accesslobby-first-party', clientId = `ci-move-${randomUUID().slice(0, 8)}`;
const row = (host, backchannel) => ({ client_id: clientId, name: 'CI moving app', redirect_uri: `https://${host}.example.test/callback`,
  logout_uri: `https://${host}.example.test/`, backchannel_logout_uri: backchannel ? `https://${host}.example.test/ended` : null });
const addresses = value => ({ redirectUri: value.redirect_uri, logoutUri: value.logout_uri, backchannelLogoutUri: value.backchannel_logout_uri });
const [before, after] = [row('old', true), row('new', false)];
await reconcileClient(base, realm, token, representation(before));

const admin = async (path, init = {}) => {
  const response = await fetch(`${base}/admin/realms/${realm}/clients${path}`, { ...init, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' } });
  assert.ok(response.ok, `${path}: ${response.status}`); return response;
};
const read = async () => { const [{ id }] = await (await admin(`?clientId=${clientId}`)).json(); return (await admin(`/${id}`)).json(); };
const { id } = await read();
const accepts = async redirect => (await fetch(`${base}/realms/${realm}/protocol/openid-connect/auth?${new URLSearchParams({ client_id: clientId, redirect_uri: redirect,
  response_type: 'code', scope: 'openid', code_challenge: 'x'.repeat(43), code_challenge_method: 'S256' })}`, { redirect: 'manual' })).status !== 400;
const both = async () => [await accepts(before.redirect_uri), await accepts(after.redirect_uri)];
assert.deepEqual(await both(), [true, false]);

// An administrator's secret, and everything else about the client, stays.
await admin(`/${id}`, { method: 'PUT', body: JSON.stringify({ clientId, publicClient: false, secret: 'ci-kept-secret-value' }) });
const settings = async () => { const { redirectUris: _redirects, webOrigins: _origins, attributes, protocolMappers, ...rest } = await read();
  const { 'post.logout.redirect.uris': _logout, 'backchannel.logout.url': _ended, 'backchannel.logout.session.required': _session, ...kept } = attributes;
  return { rest, kept, mappers: protocolMappers.map(mapper => mapper.name) }; };
const untouched = await settings();
await moveClient(base, token, clientId, addresses(before), addresses(after));
assert.deepEqual(await both(), [false, true], 'the new address is accepted and the old one is not');
assert.deepEqual(await settings(), untouched, 'nothing but the addresses changed');
const moved = await read();
assert.equal(moved.attributes['backchannel.logout.url'] ?? '', '');
assert.deepEqual([moved.webOrigins, moved.attributes['post.logout.redirect.uris']], [['https://new.example.test'], after.logout_uri]);
await moveClient(base, token, clientId, addresses(before), addresses(after)); // Repeating it is harmless.

// Moving a client back never switches a suspended app on again.
await disableIamClient(base, realm, token, clientId);
await moveClient(base, token, clientId, addresses(after), addresses(before));
const back = await read();
assert.deepEqual([back.enabled, back.redirectUris, back.attributes['backchannel.logout.url']], [false, [before.redirect_uri], before.backchannel_logout_uri]);
await admin(`/${id}`, { method: 'DELETE' });
console.info('Disposable Keycloak client: moved to a new address and back, everything else kept');
