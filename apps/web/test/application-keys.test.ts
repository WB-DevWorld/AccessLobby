import assert from 'node:assert/strict';
import test from 'node:test';
import { applicationKeysContract, handleApplicationKeyChange, parseApplicationKeys } from '../lib/application-keys';

const id = '11111111-1111-4111-8111-111111111111', key = '22222222-2222-4222-8222-222222222222', origin = 'https://app.example.test';
const payload = { contract: applicationKeysContract, application: { id, clientId: 'example', name: 'Example app' }, revision: 3, required: true, state: 'in_place', problem: null, canChange: true, maximumKeys: 2,
  keys: [{ id: key, keyId: 'a'.repeat(43), algorithm: 'ES256', addedAt: '2026-12-22T10:00:00.000Z', addedByCurrentManager: false }] };

test('keys for another app, an unknown state or a malformed key are not shown', () => {
  assert.equal(parseApplicationKeys(payload, id)?.keys[0]?.addedByCurrentManager, false);
  assert.equal(parseApplicationKeys(payload, key), null);
  for (const change of [{ state: 'fine' }, { problem: 'other' }, { maximumKeys: 0 }, { keys: [{ ...payload.keys[0], keyId: '<b>' }] }, { required: 'yes' }]) {
    assert.equal(parseApplicationKeys({ ...payload, ...change }, id), null);
  }
});

const send = async (fields: [string, string][], reply: () => Response = () => Response.json(payload), options: { origin?: string; signedIn?: boolean } = {}) => {
  const calls: { path: string; body: object }[] = [];
  const response = await handleApplicationKeyChange(new Request(`${origin}/apps/manage/${id}/keys/action`, { method: 'POST', body: new URLSearchParams(fields),
    headers: { origin: options.origin ?? origin } }), origin, id, { hasSession: async () => options.signedIn ?? true,
    api: async (path, init) => { calls.push({ path, body: init.body }); return reply(); } });
  return { status: response.status, notice: new URL(response.headers.get('location') ?? origin).searchParams.get('notice'), calls };
};

test('each key form reaches its own route with the revision the person saw', async () => {
  const base = `/v1/applications/${id}`, revision: [string, string] = ['expectedRevision', '3'];
  const cases: [[string, string][], string, object, string][] = [
    [[['intent', 'add'], revision, ['publicKey', 'PEM']], `${base}/keys`, { publicKey: 'PEM', expectedRevision: 3 }, 'added'],
    [[['intent', 'remove'], revision, ['keyId', key]], `${base}/keys/${key}/remove`, { expectedRevision: 3 }, 'removed'],
    [[['intent', 'require'], revision], `${base}/key-requirement`, { required: true, expectedRevision: 3 }, 'required'],
    [[['intent', 'allow-none'], revision], `${base}/key-requirement`, { required: false, expectedRevision: 3 }, 'optional']];
  for (const [fields, path, body, notice] of cases) assert.deepEqual(await send(fields), { status: 303, notice, calls: [{ path, body }] });
});

test('a refused, unknown or lost answer is told apart, and unsafe requests never reach the API', async () => {
  const fields: [string, string][] = [['intent', 'add'], ['expectedRevision', '3'], ['publicKey', 'PEM']];
  assert.equal((await send(fields, () => Response.json({ error: 'application_key_is_private' }, { status: 400 }))).notice, 'application_key_is_private');
  assert.equal((await send(fields, () => Response.json({ error: 'odd' }, { status: 500 }))).notice, 'unavailable');
  assert.equal((await send(fields, () => { throw new Error('lost'); })).notice, 'unavailable');
  assert.deepEqual((await send(fields, undefined, { origin: 'https://other.example.test' })).calls, []);
  assert.equal((await send(fields, undefined, { signedIn: false })).notice, 'action_not_saved');
  for (const bad of [[...fields, ['extra', '1']], [...fields, ['publicKey', 'B']], [['intent', 'remove'], ['expectedRevision', '3'], ['keyId', '../x']], [['intent', 'require']]] as [string, string][][]) {
    const result = await send(bad);
    assert.deepEqual([result.status, result.calls], [400, []]);
  }
});
