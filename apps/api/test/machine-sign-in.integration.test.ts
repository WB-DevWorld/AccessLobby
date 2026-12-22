import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { exportJWK, generateKeyPair } from 'jose';
import { PostgresIdentityStore } from '../src/identity.js';
import { machineSignInTick } from '../src/machine-sign-in-worker.js';
import { MachineSignInStore, machineClientId, machineEntry, parseMachineKey, validateMachineClaims } from '../src/machine-sign-in.js';
import { OperatorError } from '../src/operators.js';
import { openIsolatedDatabase } from './isolated-database.js';

const now = () => Math.floor(Date.now() / 1000);
const fails = (status: number, code: string) => (error: unknown) => error instanceof OperatorError && error.status === status && error.code === code;
const newKey = async (algorithm = 'ES256', options = {}) => {
  const pair = await generateKeyPair(algorithm, { extractable: true, ...options });
  return { publicKey: await exportJWK(pair.publicKey), privateKey: await exportJWK(pair.privateKey) };
};

/** Enough of the sign-in service's client API to see what the worker asks for. */
function signInService() {
  const clients = new Map<string, any>(), calls: string[] = [];
  const service = { clients, calls, down: false, fetcher: (async (input: string, init: RequestInit = {}) => {
    const url = new URL(input), method = init.method ?? 'GET', id = url.pathname.split('/clients/')[1];
    calls.push(method);
    if (service.down) return new Response('', { status: 503 });
    if (method === 'POST') { const body = JSON.parse(String(init.body)); clients.set(body.clientId, { ...body, id: randomUUID() }); return new Response('', { status: 201 }); }
    const found = [...clients.values()].find(client => client.id === id);
    if (method === 'PUT') { clients.set(found.clientId, JSON.parse(String(init.body))); return new Response(null, { status: 204 }); }
    return Response.json(id ? found : [...clients.values()].filter(client => client.clientId === url.searchParams.get('clientId')));
  }) as typeof fetch };
  return service;
}

async function fixture() {
  const { pool, close } = await openIsolatedDatabase();
  const signIn = async () => {
    const actor = { issuer: 'https://machines.fixture.invalid/realms/owned', subject: randomUUID(), client: 'accesslobby-web', sid: randomUUID(), issuedAt: now(), expiresAt: now() + 300 };
    return { actor, id: (await new PostgresIdentityStore(pool).resolve(actor)).id };
  };
  const [owner, stranger, reviewer] = [await signIn(), await signIn(), await signIn()];
  const app = randomUUID();
  await pool.query(`INSERT INTO applications(id,client_id,name,owner_person_id,redirect_uri,logout_uri,visibility,admission,origin_challenge,status,trust_class,
      activated_at,origin_verified_at,origin_verified_host,review_reference)
    VALUES($1,'agent-app','Agent app',$2,'https://agent.example.test/callback','https://agent.example.test/','hidden','grant_required',$3,'active','first_party',now(),now(),'agent.example.test','test:machine')`,
  [app, owner.id, randomBytes(32).toString('hex')]);
  const store = new MachineSignInStore(pool), service = signInService();
  const register = async (name: string) => (await store.create(owner.id, owner.actor, { kind: 'ai_agent', name, purpose: 'Prepares the weekly report.',
    organizationId: null, days: 30, applications: [{ id: app, access: 'write' }] })).identity.id;
  const approve = (id: string) => pool.query(`UPDATE machine_identities SET status='approved',decided_by=$2,decided_at=now(),decision_reference='ticket:1',version=version+1 WHERE id=$1`, [id, reviewer.id]);
  const work = () => machineSignInTick({ pool, base: 'http://iam:8080', fetcher: service.fetcher }, async () => 'worker-token');
  const due = (id: string) => pool.query("UPDATE machine_identity_sign_in SET next_attempt_at=now()-interval '1 second' WHERE machine_identity_id=$1", [id]);
  const view = async (id: string) => (await store.detail(owner.id, owner.actor, id)).identity;
  return { pool, close, owner, stranger, app, store, service, register, approve, work, due, view };
}

test('only a sound public key is accepted, and a private key is named as such', async () => {
  const ec = await newKey(), rsa = await newKey('RS256');
  assert.match((await parseMachineKey(ec.publicKey)).keyId, /^[A-Za-z0-9_-]{43}$/);
  assert.deepEqual(Object.keys((await parseMachineKey({ ...rsa.publicKey, kid: 'mine', alg: 'none', x5u: 'https://x' })).key).sort(), ['e', 'kty', 'n']);
  for (const key of [ec.privateKey, rsa.privateKey, { kty: 'oct', k: 'AAAA' }]) await assert.rejects(parseMachineKey(key), fails(400, 'machine_key_is_private'));
  const offCurve = { ...ec.publicKey, y: ec.publicKey.x };
  for (const key of [null, [], 'x', {}, offCurve, { ...ec.publicKey, crv: 'P-384' }, { ...rsa.publicKey, e: 'Aw' }, { ...rsa.publicKey, n: rsa.publicKey.n!.slice(0, 171) }]) {
    await assert.rejects(parseMachineKey(key), fails(400, 'invalid_machine_key'));
  }
});

test('only a short-lived token made for machines is read as one', () => {
  const id = randomUUID(), good = { azp: machineClientId(id), aud: 'accesslobby-machine', iat: now(), exp: now() + 300 };
  assert.deepEqual(validateMachineClaims(good), { identityId: id, issuedAt: good.iat });
  for (const bad of [{ azp: 'matlao-web' }, { azp: undefined }, { azp: `machine-${id}x` }, { aud: 'accesslobby-api' }, { aud: ['accesslobby-machine', 'accesslobby-api'] },
    { exp: now() + 3600 }, { iat: now() + 60, exp: now() + 120 }, { iat: undefined }]) assert.throws(() => validateMachineClaims({ ...good, ...bad }), JSON.stringify(bad));
});

test('the owner registers a key, the worker sets it up, and the app gets a live answer', async () => {
  const f = await fixture();
  try {
    const id = await f.register('Report agent'), { publicKey, privateKey } = await newKey();
    await assert.rejects(f.store.setKey(f.stranger.id, f.stranger.actor, id, { publicKey, expectedVersion: 1 }), fails(404, 'machine_identity_not_found'));
    await assert.rejects(f.store.setKey(f.owner.id, f.owner.actor, id, { publicKey: privateKey, expectedVersion: 1 }), fails(400, 'machine_key_is_private'));
    await assert.rejects(f.store.setKey(f.owner.id, f.owner.actor, id, { publicKey, expectedVersion: 9 }), fails(409, 'machine_identity_changed'));
    const set = await f.store.setKey(f.owner.id, f.owner.actor, id, { publicKey, expectedVersion: 1 });
    assert.equal(set.identity.signIn?.status, 'waiting');
    assert.equal((await f.store.setKey(f.owner.id, f.owner.actor, id, { publicKey, expectedVersion: 1 })).changed, false);
    // A key alone does nothing before approval.
    assert.deepEqual(await f.work(), { machine: 'idle' });
    await f.approve(id);
    const entry = () => machineEntry(f.pool, { identityId: id, issuedAt: now() }, 'agent-app');
    await assert.rejects(entry(), fails(403, 'machine_access_denied'));
    assert.deepEqual(await f.work(), { machine: 'ready', identityId: id });
    const client = f.service.clients.get(machineClientId(id));
    assert.equal(client.clientAuthenticatorType, 'client-jwt');
    assert.equal(client.secret, undefined);
    assert.equal(client.name, undefined);
    assert.deepEqual(Object.keys(JSON.parse(client.attributes['jwks.string']).keys[0]).sort(), ['alg', 'crv', 'kid', 'kty', 'use', 'x', 'y']);
    assert.deepEqual((await entry()).application, { clientId: 'agent-app', access: 'write' });
    assert.equal((await entry()).identity.organizationId, null);
    assert(!JSON.stringify(await entry()).includes(f.owner.id), 'The owner\'s person ID is not given to an app');
    // A token from before the key was in place is refused.
    await assert.rejects(machineEntry(f.pool, { identityId: id, issuedAt: now() - 60 }, 'agent-app'), fails(403, 'machine_access_denied'));
    await assert.rejects(machineEntry(f.pool, { identityId: id, issuedAt: now() }, 'other-app'), fails(403, 'machine_access_denied'));
    await assert.rejects(machineEntry(f.pool, { identityId: id, issuedAt: now() }, undefined), fails(400, 'invalid_machine_entry_query'));

    // Replacing the key pauses sign-in until the worker has it; another identity cannot use the same key.
    const next = await newKey('RS256'), version = (await f.view(id)).version;
    await f.store.setKey(f.owner.id, f.owner.actor, id, { publicKey: next.publicKey, expectedVersion: version });
    await assert.rejects(entry(), fails(403, 'machine_access_denied'));
    assert.deepEqual(await f.work(), { machine: 'ready', identityId: id });
    assert.equal(f.service.clients.get(machineClientId(id)).attributes['token.endpoint.auth.signing.alg'], 'RS256');
    await entry();
    const second = await f.register('Second agent');
    await assert.rejects(f.store.setKey(f.owner.id, f.owner.actor, second, { publicKey: next.publicKey, expectedVersion: 1 }), fails(409, 'machine_key_in_use'));

    await f.pool.query("UPDATE applications SET status='suspended',suspended_at=now(),suspended_by=$2,suspension_reference='ticket:2' WHERE id=$1", [f.app, f.owner.id]);
    await assert.rejects(entry(), fails(403, 'machine_access_denied'));
    await f.store.stop(f.owner.id, f.owner.actor, id, { confirm: true });
    assert.deepEqual(await f.work(), { machine: 'closed', identityId: id });
    assert.equal(f.service.clients.get(machineClientId(id)).enabled, false);
    await assert.rejects(f.store.setKey(f.owner.id, f.owner.actor, id, { publicKey, expectedVersion: 1 }), fails(409, 'machine_identity_closed'));
    const { history } = await f.store.detail(f.owner.id, f.owner.actor, id);
    assert.deepEqual(history.map(item => item.action), ['stopped', 'key_set', 'key_set', 'created']);
    const audit = await f.pool.query("SELECT action FROM operator_audit_events WHERE target_id=$1 ORDER BY id", [id]);
    assert.deepEqual(audit.rows.map(row => row.action), ['machine_identity.sign_in_ready', 'machine_identity.sign_in_ready', 'machine_identity.sign_in_closed']);
  } finally { await f.close(); }
});

test('an outage is retried later, a foreign client is left alone, and an unused key needs no call', async () => {
  const f = await fixture();
  try {
    const id = await f.register('Outage agent');
    await f.store.setKey(f.owner.id, f.owner.actor, id, { publicKey: (await newKey()).publicKey, expectedVersion: 1 });
    await f.approve(id);
    f.service.down = true;
    assert.deepEqual(await f.work(), { machine: 'waiting', identityId: id });
    assert.equal((await f.view(id)).signIn?.problem, 'sign_in_service_unavailable');
    assert.deepEqual(await f.work(), { machine: 'idle' }, 'It is not tried again at once');
    f.service.down = false; await f.due(id);
    assert.deepEqual(await f.work(), { machine: 'ready', identityId: id });
    assert.equal((await f.view(id)).signIn?.problem, null);

    // Stopped during an outage: refused at once, and switched off when the service is back.
    f.service.down = true;
    await f.store.stop(f.owner.id, f.owner.actor, id, { confirm: true });
    assert.deepEqual(await f.work(), { machine: 'waiting', identityId: id });
    f.service.down = false; await f.due(id);
    assert.deepEqual(await f.work(), { machine: 'closed', identityId: id });

    const taken = await f.register('Taken agent'), foreign = { clientId: machineClientId(taken), id: randomUUID(), enabled: true, attributes: {} };
    f.service.clients.set(foreign.clientId, foreign);
    await f.store.setKey(f.owner.id, f.owner.actor, taken, { publicKey: (await newKey()).publicKey, expectedVersion: 1 });
    await f.approve(taken);
    assert.deepEqual(await f.work(), { machine: 'failed', identityId: taken });
    assert.equal(f.service.clients.get(foreign.clientId), foreign);

    const unused = await f.register('Unused agent');
    await f.store.setKey(f.owner.id, f.owner.actor, unused, { publicKey: (await newKey()).publicKey, expectedVersion: 1 });
    await f.store.stop(f.owner.id, f.owner.actor, unused, { confirm: true });
    const before = f.service.calls.length;
    assert.deepEqual(await f.work(), { machine: 'closed', identityId: unused });
    assert.equal(f.service.calls.length, before);
  } finally { await f.close(); }
});
