import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import test from 'node:test';
import { handleAdminMachineIdentityAction, handleMachineIdentityAction, machineKeyFromText } from '../lib/machine-identity-action';
import { machineStatus, parseMachineIdentities, parseMachineIdentity, parseMachineIdentityDetail, type MachineIdentity } from '../lib/machine-identities';

const origin = 'https://web.example.test', id = 'b81b1db0-98b3-4e61-9922-e1bedfefba11', app = 'c81b1db0-98b3-4e61-9922-e1bedfefba12', person = 'd81b1db0-98b3-4e61-9922-e1bedfefba13';
const agent = { id, kind: 'ai_agent', name: 'Report writer', purpose: 'Writes the weekly report.', owner: { type: 'person', id: person }, responsiblePersonId: person, state: 'approved',
  version: 2, createdAt: '2026-12-22T10:00:00.000Z', expiresAt: '2027-03-22T10:00:00.000Z', decidedAt: null, stoppedAt: null,
  applications: [{ id: app, name: 'Shop', access: 'read', available: true }], otherApplications: [], signIn: null };
const signIn = (status: string, problem: string | null = null) => ({ clientId: `machine-${id}`, status, keyId: 'k'.repeat(43), problem });
const post = (form: Record<string, string>, path = '/apps/manage/agents/action', from = origin) => new Request(origin + path, { method: 'POST',
  headers: { origin: from, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(form) });
const location = (response: Response) => response.headers.get('location')?.replace(origin, '');

test('the API answer is checked before anything is shown', () => {
  const list = { contract: 'accesslobby.machine-identities.v0.1', truncated: false, identities: [agent], owners: [{ organizationId: null, name: null, applications: [{ id: app, name: 'Shop' }] }] };
  assert.equal(parseMachineIdentities(list)?.identities[0]!.name, 'Report writer');
  for (const bad of [{ ...list, contract: 'x' }, { ...list, owners: [] }, { ...list, identities: [{ ...agent, state: 'fine' }] }, { ...list, identities: undefined }]) assert.equal(parseMachineIdentities(bad), null);
  assert.equal(parseMachineIdentity({ ...agent, signIn: { ...signIn('ready'), clientId: 'machine-other' } }), null);
  assert.equal(parseMachineIdentityDetail({ contract: list.contract, identity: agent, history: [] }, app), null, 'Another record is refused');
});

test('the status says it works only when it really can', () => {
  const label = (over: object) => machineStatus({ ...agent, ...over } as unknown as MachineIdentity).label;
  assert.equal(label({ signIn: signIn('ready') }), 'Working');
  assert.equal(label({}), 'Needs a key');
  assert.equal(label({ signIn: signIn('waiting') }), 'Setting up sign-in');
  for (const state of ['requested', 'rejected', 'stopped', 'expired', 'owner_unavailable', 'responsible_person_needed', 'no_app_available']) {
    assert.notEqual(label({ state, signIn: signIn('ready') }), 'Working', state);
  }
});

test('a public key is accepted as PEM or JSON, and a private key never leaves this server', async () => {
  const ec = generateKeyPairSync('ec', { namedCurve: 'P-256' }), rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const pem = (key: typeof ec.publicKey) => key.export({ type: 'spki', format: 'pem' }).toString();
  const { kty, crv, x, y } = ec.publicKey.export({ format: 'jwk' });
  assert.deepEqual(await machineKeyFromText(`\n${pem(ec.publicKey).replaceAll('\n', '\r\n')}\n`), { key: { kty, crv, x, y } });
  assert.deepEqual(Object.keys((await machineKeyFromText(pem(rsa.publicKey)) as { key: object }).key), ['kty', 'n', 'e']);
  assert.deepEqual(await machineKeyFromText(JSON.stringify({ kty, crv, x, y })), { key: { kty, crv, x, y } });
  let calls = 0;
  const api = async () => { calls++; return Response.json({}); };
  for (const secret of [ec.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(), ec.privateKey.export({ type: 'sec1', format: 'pem' }).toString(), JSON.stringify(ec.privateKey.export({ format: 'jwk' }))]) {
    const response = await handleMachineIdentityAction(post({ intent: 'key', id, expectedVersion: '2', publicKey: secret }), origin, { hasSession: async () => true, api });
    assert.equal(location(response), `/apps/manage/agents/${id}?notice=machine_key_is_private`);
  }
  for (const text of ['', 'hello', '{"kty":', '-----BEGIN PUBLIC KEY-----\nAAAA\n-----END PUBLIC KEY-----']) assert.deepEqual(await machineKeyFromText(text), { problem: 'invalid_machine_key' });
  assert.equal(calls, 0);
});

test('owner actions send exact bodies and never claim an unconfirmed result', async () => {
  const sent: unknown[] = [];
  const run = (form: Record<string, string>, reply: () => Response | Promise<Response>, session = true) => handleMachineIdentityAction(post(form), origin,
    { hasSession: async () => session, api: async (path, init) => { sent.push([path, init.body]); return reply(); } });
  const ok = (over = {}, changed = true) => () => Response.json({ contract: 'accesslobby.machine-identities.v0.1', identity: { ...agent, ...over }, changed });
  const create = { intent: 'create', kind: 'ai_agent', name: 'Report writer', purpose: 'Writes the\nweekly report.', days: '90', organizationId: '', [`app-${app}`]: 'read', [`app-${person}`]: '' };
  assert.equal(location(await run(create, ok({ state: 'requested' }))), `/apps/manage/agents/${id}?notice=created`);
  assert.deepEqual(sent[0], ['/v1/machine-identities', { kind: 'ai_agent', name: 'Report writer', purpose: 'Writes the weekly report.', days: 90, organizationId: null, applications: [{ id: app, access: 'read' }] }]);
  // PLT-001: the choice is sent only when it was ticked.
  assert.equal((sent[0] as [string, object])[1].hasOwnProperty('requestsApps'), false);
  await run({ intent: 'create', kind: 'service', name: 'Shops', purpose: 'Asks for each new shop.', days: '90', organizationId: person, requestsApps: 'yes' }, ok({ requestsApps: true }));
  assert.equal((sent.pop() as [string, { requestsApps: boolean }])[1].requestsApps, true);
  assert.equal(location(await run(create, () => Response.json({ error: 'machine_identity_name_in_use' }, { status: 409 }))), '/apps/manage/agents?notice=machine_identity_name_in_use');
  assert.equal(location(await run({ intent: 'stop', id }, ok({ state: 'stopped' }))), `/apps/manage/agents/${id}?notice=stopped`);
  assert.equal(location(await run({ intent: 'stop', id }, ok())), `/apps/manage/agents/${id}?notice=unavailable`, 'A stop is claimed only when the answer says stopped');
  assert.equal(location(await run({ intent: 'stop', id }, () => { throw new Error('lost'); })), `/apps/manage/agents/${id}?notice=unavailable`);
  assert.equal(location(await run({ intent: 'responsible', id, expectedVersion: '2' }, ok({}, false))), `/apps/manage/agents/${id}?notice=unchanged`);
  assert.match(location(await run({ intent: 'stop', id }, ok(), false))!, /notice=action_not_saved.*agents/);
  const count = sent.length;
  for (const bad of [{ intent: 'stop', id: 'x' }, { intent: 'stop', id, extra: '1' }, { intent: 'delete', id }, { ...create, [`app-${app}`]: 'admin' }]) assert.equal((await run(bad as Record<string, string>, ok())).status, 400);
  assert.equal((await handleMachineIdentityAction(post({ intent: 'stop', id }, undefined, 'https://elsewhere.test'), origin, { hasSession: async () => true, api: async () => Response.json({}) })).status, 403);
  assert.equal(sent.length, count);
});

test('operator decisions need the matching permission and a reference', async () => {
  const access = (reviewApplications: boolean, activateApplications: boolean) => async () => ({ state: 'ready' as const, access: { capabilities: { read: true, reviewApplications, activateApplications } } as never });
  const reply = (state: string, changed = true) => async () => Response.json({ contract: 'accesslobby.admin-machine-identities.v0.1', changed, identity: { ...agent, state, createdBy: person, approvable: false, decisionReference: 'ticket:1' } });
  const run = (form: Record<string, string>, getAccess: ReturnType<typeof access>, api: () => Promise<Response>) => handleAdminMachineIdentityAction(post(form, '/admin/agents/action'), origin, { getAccess, api });
  const approve = { id, decision: 'approved', reference: 'ticket:1', expectedVersion: '1' }, stop = { ...approve, decision: 'stop' };
  assert.equal(location(await run(approve, access(true, false), reply('approved'))), '/admin/agents?notice=approved');
  assert.equal(location(await run(stop, access(false, true), reply('stopped'))), '/admin/agents?notice=stopped');
  assert.equal((await run(approve, access(false, true), reply('approved'))).status, 403);
  assert.equal((await run(stop, access(true, false), reply('stopped'))).status, 403);
  assert.equal(location(await run({ ...approve, reference: 'no spaces' }, access(true, false), reply('approved'))), '/admin/agents?notice=invalid_reference');
  assert.equal((await run({ id, decision: 'approved', reference: 'ticket:1' }, access(true, false), reply('approved'))).status, 400);
  assert.equal(location(await run(approve, access(true, false), async () => Response.json({ error: 'independent_reviewer_required' }, { status: 403 }))), '/admin/agents?notice=independent_reviewer_required');
});
