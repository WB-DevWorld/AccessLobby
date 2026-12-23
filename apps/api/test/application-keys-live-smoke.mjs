/** CI only: an app's keys on a disposable real Keycloak (DEV-003). A made-up code
 * is enough: the token endpoint checks the app first, so `invalid_client` means
 * the app was refused and `invalid_grant` means it was accepted. */
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { SignJWT } from 'jose';
import { parseApplicationKey } from '../dist/application-keys.js';
import { applyClientKeys } from '../dist/application-keys-worker.js';
import { reconcileClient, representation } from '../dist/provision-app.js';

const token = process.env.IAM_SMOKE_TOKEN;
if (!token || process.env.CI !== 'true') throw new Error('CI-only IAM token required');
const base = 'http://127.0.0.1:8080', realm = 'accesslobby-first-party', clientId = `ci-keys-${randomUUID().slice(0, 8)}`;
const redirectUri = 'https://keys.example.test/callback';
const { issuer, token_endpoint: endpoint } = await (await fetch(`${base}/realms/${realm}/.well-known/openid-configuration`)).json();
const tokenEndpoint = new URL(new URL(endpoint).pathname, base);
await reconcileClient(base, realm, token, representation({ client_id: clientId, name: 'CI keys', redirect_uri: redirectUri, logout_uri: 'https://keys.example.test/' }));

const make = async (alg, type, options) => {
  const { publicKey, privateKey } = generateKeyPairSync(type, options);
  return { alg, privateKey, public: await parseApplicationKey(publicKey.export({ type: 'spki', format: 'pem' })) };
};
const first = await make('ES256', 'ec', { namedCurve: 'P-256' }), second = await make('RS256', 'rsa', { modulusLength: 2048 });
const set = (required, ...keys) => applyClientKeys(base, token, { clientId, redirectUri, required, keys: keys.map(key => key.public) });
const answer = async key => {
  const assertion = key && await new SignJWT({}).setProtectedHeader({ alg: key.alg, kid: key.public.keyId }).setIssuer(clientId).setSubject(clientId)
    .setAudience(issuer).setJti(randomUUID()).setIssuedAt().setExpirationTime('60s').sign(key.privateKey);
  const response = await fetch(tokenEndpoint, { method: 'POST', body: new URLSearchParams({ grant_type: 'authorization_code', client_id: clientId, code: 'made-up',
    redirect_uri: redirectUri, code_verifier: 'x'.repeat(43),
    ...(assertion ? { client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer', client_assertion: assertion } : {}) }) });
  return (await response.json()).error;
};
const answers = async () => [await answer(), await answer(first), await answer(second)];
const yes = 'invalid_grant', no = 'invalid_client';
assert.deepEqual(await answers(), [yes, yes, yes], 'before any key, a key that is sent is ignored');
await set(false, first);
assert.deepEqual(await answers(), [yes, yes, yes], 'an added key is not required yet');
await set(true, first);
assert.deepEqual(await answers(), [no, yes, no], 'only the registered key works once it is required');
await set(true, first, second);
assert.deepEqual(await answers(), [no, yes, yes], 'both keys work while one is being replaced');
await set(true, second);
assert.deepEqual(await answers(), [no, no, yes], 'a removed key stops at once');
await set(false);
assert.deepEqual(await answers(), [yes, yes, yes], 'an app can go back to signing in without a key');
console.info('Disposable Keycloak client: keys added, required, replaced and removed');
