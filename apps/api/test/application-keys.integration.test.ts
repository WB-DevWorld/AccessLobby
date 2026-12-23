import assert from 'node:assert/strict';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { ApplicationKeyStore, parseApplicationKey } from '../src/application-keys.js';
import { applicationKeysTick } from '../src/application-keys-worker.js';
import { ApplicationError, ApplicationStore } from '../src/applications.js';
import { PostgresIdentityStore } from '../src/identity.js';
import { OrganizationStore } from '../src/organizations.js';
import { OwnerApplicationProgressStore } from '../src/owner-application-progress.js';
import { openIsolatedDatabase } from './isolated-database.js';

const fails = (status: number, code: string) => (error: unknown) => error instanceof ApplicationError && error.status === status && error.code === code;
const pair = (kind: 'ec' | 'rsa' = 'ec', bits = 2048) => kind === 'ec' ? generateKeyPairSync('ec', { namedCurve: 'P-256' }) : generateKeyPairSync('rsa', { modulusLength: bits });
const pem = () => pair().publicKey.export({ type: 'spki', format: 'pem' }) as string;

test('a public key is accepted as PEM or JWK, and the two forms are the same key', async () => {
  for (const kind of ['ec', 'rsa'] as const) {
    const { publicKey } = pair(kind);
    const fromPem = await parseApplicationKey(`\n${publicKey.export({ type: 'spki', format: 'pem' })}\n`);
    assert.deepEqual(await parseApplicationKey(JSON.stringify(publicKey.export({ format: 'jwk' }))), fromPem);
    assert.match(fromPem.keyId, /^[A-Za-z0-9_-]{43}$/);
  }
});

test('a private key is refused as private in every form, and weak or malformed keys are refused', async () => {
  const { privateKey } = pair(), rsa = pair('rsa').privateKey;
  for (const secret of [privateKey.export({ type: 'pkcs8', format: 'pem' }), privateKey.export({ type: 'sec1', format: 'pem' }),
    rsa.export({ type: 'pkcs1', format: 'pem' }), JSON.stringify(privateKey.export({ format: 'jwk' })), '{"kty":"oct","k":"c2VjcmV0"}']) {
    await assert.rejects(parseApplicationKey(secret), fails(400, 'application_key_is_private'));
  }
  const offCurve = { ...pair().publicKey.export({ format: 'jwk' }), y: 'A'.repeat(43) };
  for (const bad of [undefined, 7, '', 'hello', 'null', '[]', '{}', JSON.stringify(offCurve), 'x'.repeat(4097),
    pair('rsa', 1024).publicKey.export({ type: 'spki', format: 'pem' }), generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'pem' }),
    '-----BEGIN PUBLIC KEY-----\nnot a key\n-----END PUBLIC KEY-----']) {
    await assert.rejects(parseApplicationKey(bad), fails(400, 'invalid_application_key'));
  }
});

/** Stands in for the sign-in service's admin API. The real one is checked by application-keys-live.mjs. */
function signInService(client: Record<string, unknown>) {
  const state = { client, down: false, writes: 0, beforeWrite: async () => {} };
  const fetcher = (async (url: string, init: RequestInit = {}) => {
    if (state.down) return new Response('', { status: 503 });
    if (init.method === 'PUT') { await state.beforeWrite(); state.client = JSON.parse(String(init.body)) as Record<string, unknown>; state.writes++; return new Response(null, { status: 204 }); }
    return Response.json(url.includes('?clientId=') ? [state.client] : state.client);
  }) as typeof fetch;
  return { state, fetcher };
}

test('managers add, require, replace and remove keys, and the worker copies exactly that', async () => {
  const { pool, close } = await openIsolatedDatabase();
  try {
    const now = Math.floor(Date.now() / 1000), issuer = 'https://keys.fixture.invalid/realms/owned';
    const signIn = async () => {
      const actor = { issuer, subject: randomUUID(), client: 'accesslobby-web', sid: randomUUID(), issuedAt: now, expiresAt: now + 300 };
      return { actor, id: (await new PostgresIdentityStore(pool).resolve(actor)).id };
    };
    const [owner, administrator, stranger] = [await signIn(), await signIn(), await signIn()];
    const organizations = new OrganizationStore(pool), organization = await organizations.create(owner.id, 'Keys test company');
    await pool.query("INSERT INTO organization_memberships(organization_id,person_id,role,status) VALUES($1,$2,'administrator','active')", [organization.id, administrator.id]);
    const { id: app } = await new ApplicationStore(pool, ['accesslobby-web']).request(owner.id, { clientId: 'keys-app', name: 'Keys app',
      redirectUri: 'https://keys.example.test/callback', logoutUri: 'https://keys.example.test/', visibility: 'discoverable', admission: 'authenticated_open', organizationId: organization.id });
    const store = new ApplicationKeyStore(pool);
    const read = () => store.detail(owner.id, app, owner.actor);
    const add = (publicKey: string, expectedRevision: number, by = owner) => store.add(by.id, app, by.actor, { publicKey, expectedRevision });
    const require = (required: boolean, expectedRevision: number) => store.require(owner.id, app, owner.actor, { required, expectedRevision });
    const remove = (key: string, expectedRevision: number) => store.remove(owner.id, app, owner.actor, key, { expectedRevision });
    assert.equal((await read()).canChange, false);
    await assert.rejects(add(pem(), 0), fails(409, 'application_keys_unavailable'));
    await pool.query("UPDATE applications SET status='active',trust_class='first_party',activated_at=now(),origin_verified_at=now(),origin_verified_host='_accesslobby-verify.keys.example.test',review_reference='test:keys' WHERE id=$1", [app]);

    const { state: service, fetcher } = signInService({ id: 'c1', clientId: 'keys-app', enabled: true, publicClient: true, clientAuthenticatorType: 'client-secret',
      redirectUris: ['https://keys.example.test/callback'], name: 'Keys app', attributes: { 'pkce.code.challenge.method': 'S256' } });
    const retry = () => pool.query('UPDATE application_key_settings SET next_attempt_at=clock_timestamp()');
    const tick = async () => { await retry(); return (await applicationKeysTick({ pool, base: 'http://127.0.0.1:8080', fetcher }, async () => 'token')).keys; };
    const stored = () => (JSON.parse((service.client.attributes as Record<string, string>)['jwks.string'] || '{"keys":[]}') as { keys: { kid: string }[] }).keys.map(key => key.kid);
    assert.equal(await tick(), 'idle');

    // The first key goes in while the app still signs in without one.
    const first = pem();
    await assert.rejects(require(true, 0), fails(409, 'application_key_not_ready'));
    let view = await add(first, 0);
    assert.deepEqual([view.state, view.required, view.keys.length, view.keys[0]!.algorithm], ['waiting', false, 1, 'ES256']);
    await assert.rejects(add(pem(), 0), fails(409, 'application_keys_changed'));
    await assert.rejects(require(true, view.revision), fails(409, 'application_key_not_ready'));
    service.down = true;
    assert.equal(await tick(), 'waiting');
    assert.deepEqual([(await read()).problem, (await read()).state], ['sign_in_service_unavailable', 'waiting']);
    service.down = false;
    assert.equal(await tick(), 'in_place');
    assert.deepEqual([service.client.publicClient, service.client.clientAuthenticatorType, service.client.name], [true, 'client-jwt', 'Keys app']);
    assert.deepEqual(stored(), [view.keys[0]!.keyId]);
    view = await read();
    assert.deepEqual([view.state, view.problem], ['in_place', null]);

    // Then the app must use it.
    view = await require(true, view.revision);
    assert.equal(service.client.publicClient, true);
    assert.equal(await tick(), 'in_place');
    assert.equal(service.client.publicClient, false);
    assert.equal((await require(true, view.revision)).revision, view.revision, 'no change makes no new work');
    await assert.rejects(remove(view.keys[0]!.id, view.revision), fails(409, 'application_key_last'));

    // Replacing: both work together, then the old one goes and cannot come back.
    view = await add(pair('rsa').publicKey.export({ type: 'spki', format: 'pem' }) as string, view.revision, administrator);
    await assert.rejects(remove(view.keys[0]!.id, view.revision), fails(409, 'application_key_not_ready'));
    assert.equal(await tick(), 'in_place');
    assert.equal(stored().length, 2);
    await assert.rejects(add(pem(), view.revision), fails(409, 'application_key_limit'));
    view = await remove(view.keys[0]!.id, view.revision);
    assert.equal(await tick(), 'in_place');
    assert.deepEqual(stored(), [view.keys[0]!.keyId]);
    await assert.rejects(add(first, view.revision), fails(409, 'application_key_used'));

    // The person who added the remaining key stops managing the app.
    const progress = new OwnerApplicationProgressStore(pool);
    assert.deepEqual([view.keys[0]!.addedByCurrentManager, (await progress.detail(owner.id, app, owner.actor)).keysToReplace], [true, 0]);
    await organizations.changeRole(owner.id, organization.id, administrator.id, 'member');
    assert.deepEqual([(await read()).keys[0]!.addedByCurrentManager, (await progress.detail(owner.id, app, owner.actor)).keysToReplace], [false, 1]);
    await assert.rejects(store.detail(administrator.id, app, administrator.actor), fails(404, 'application_not_found'));
    await assert.rejects(add(pem(), view.revision, stranger), fails(404, 'application_not_found'));

    // A change made while the worker is writing is not reported as in place.
    view = await require(false, view.revision);
    service.beforeWrite = async () => { service.beforeWrite = async () => {}; await add(pem(), view.revision); };
    assert.equal(await tick(), 'in_place');
    assert.equal((await read()).state, 'waiting');
    assert.equal(await tick(), 'in_place');
    assert.equal((await read()).state, 'in_place');
    assert.equal(stored().length, 2);

    // A suspension that lands during the write leaves the client switched off.
    view = await read();
    view = await remove(view.keys[0]!.id, view.revision);
    service.beforeWrite = async () => { service.beforeWrite = async () => {}; await pool.query("UPDATE applications SET status='suspended',suspended_at=now(),suspension_reference='test:suspended' WHERE id=$1", [app]); };
    await tick();
    assert.equal(service.client.enabled, false);
    await assert.rejects(add(pem(), view.revision), fails(409, 'application_keys_unavailable'));

    const events = (await pool.query<{ action: string }>("SELECT action FROM application_events WHERE application_id=$1 AND action LIKE 'application.key%'", [app])).rows.map(row => row.action);
    assert.deepEqual(events, ['key_added', 'keys_required', 'key_added', 'key_removed', 'keys_optional', 'key_added', 'key_removed'].map(action => `application.${action}`));
  } finally { await close(); }
});

test('the worker leaves alone a client that has an administrator\'s secret or other addresses', async () => {
  const { applyClientKeys } = await import('../src/application-keys-worker.js');
  const wanted = { clientId: 'keys-app', redirectUri: 'https://keys.example.test/callback', required: false, keys: [await parseApplicationKey(pem())] };
  const approved = { id: 'c1', clientId: 'keys-app', enabled: true, publicClient: true, clientAuthenticatorType: 'client-secret', redirectUris: [wanted.redirectUri], attributes: {} };
  for (const [change, code] of [[{ publicClient: false }, 'administrator_secret_in_use'], [{ redirectUris: ['https://other.example.test/'] }, 'sign_in_settings_differ'],
    [{ enabled: false }, 'sign_in_settings_differ'], [{ clientId: 'keys-app-2' }, 'sign_in_settings_differ']] as const) {
    const { state, fetcher } = signInService({ ...approved, ...change });
    await assert.rejects(applyClientKeys('http://127.0.0.1:8080', 'token', wanted, fetcher), { code });
    assert.equal(state.writes, 0);
  }
  await assert.rejects(applyClientKeys('http://127.0.0.1:8080', 'token', { ...wanted, required: true, keys: [] }, signInService(approved).fetcher), { code: 'sign_in_settings_differ' });
});
