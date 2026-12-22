import assert from 'node:assert/strict';
import { test } from 'node:test';
import { handleContextAction } from '../lib/context-action';
import { contextError } from '../lib/context-errors';
import type { CurrentIdentityResult } from '../lib/current-identity-model';
const notSaved = (base: string, page: string) => `${base}/?${new URLSearchParams({ notice: 'action_not_saved', returnTo: page })}`;

const origin = 'https://account.organization.example.test', personId = '11111111-1111-4111-8111-111111111111',
  organizationId = '22222222-2222-4222-8222-222222222222', target = '33333333-3333-4333-8333-333333333333',
  invitationId = '44444444-4444-4444-8444-444444444444';
const identity: CurrentIdentityResult = { state: 'ready', person: { id: personId, status: 'active' } };
const request = (fields: Record<string, string> | URLSearchParams | string | Uint8Array, headers: Record<string, string> = {}, method = 'POST') =>
  new Request(origin + '/contexts/action', { method, headers: { origin, 'content-type': 'application/x-www-form-urlencoded', ...headers },
    ...(method === 'POST' ? { body: fields instanceof Uint8Array ? new Uint8Array(fields).buffer :
      typeof fields === 'string' || fields instanceof URLSearchParams ? fields : new URLSearchParams(fields) } : {}) });
const select = async () => { throw new Error('Selection must not change'); };

test('native organization actions forward only their deliberate exact target and require matching success replies', async () => {
  const cases: Array<{ fields: Record<string, string>; path: string; method: string; body?: object; reply: object; destination: string }> = [
    { fields: { intent: 'create', name: 'New organization' }, path: '/v1/organizations', method: 'POST', body: { name: 'New organization' },
      reply: { id: organizationId, name: 'New organization', role: 'owner' }, destination: `/organizations/${organizationId}?notice=created` },
    { fields: { intent: 'invite', organizationId, personId: target, role: 'member' }, path: `/v1/organizations/${organizationId}/invitations`, method: 'POST', body: { personId: target, role: 'member' },
      reply: { id: invitationId, organizationId, personId: target, role: 'member' }, destination: `/organizations/${organizationId}?notice=invite` },
    ...['accept', 'decline'].map(intent => ({ fields: { intent, invitationId }, path: `/v1/invitations/${invitationId}/respond`, method: 'POST', body: { decision: intent },
      reply: { organizationId, accepted: intent === 'accept' }, destination: `/contexts?notice=${intent}` })),
    { fields: { intent: 'revoke', organizationId, invitationId }, path: `/v1/organizations/${organizationId}/invitations/${invitationId}`, method: 'DELETE',
      reply: { revoked: true }, destination: `/organizations/${organizationId}?notice=revoke` },
    { fields: { intent: 'role', organizationId, personId: target, role: 'administrator' }, path: `/v1/organizations/${organizationId}/members/${target}`, method: 'PATCH', body: { role: 'administrator' },
      reply: { personId: target, role: 'administrator' }, destination: `/organizations/${organizationId}?notice=role` },
    { fields: { intent: 'role', organizationId, personId: target, role: 'administrator', expectedRole: 'member' }, path: `/v1/organizations/${organizationId}/members/${target}`, method: 'PATCH',
      body: { role: 'administrator', expectedRole: 'member' }, reply: { personId: target, role: 'administrator' }, destination: `/organizations/${organizationId}?notice=role` },
    { fields: { intent: 'remove', organizationId, personId: target }, path: `/v1/organizations/${organizationId}/members/${target}`, method: 'DELETE',
      reply: { personId: target, status: 'removed' }, destination: `/organizations/${organizationId}?notice=remove` },
    { fields: { intent: 'leave', organizationId, personId }, path: `/v1/organizations/${organizationId}/members/${personId}`, method: 'DELETE',
      reply: { personId, status: 'left' }, destination: '/contexts?notice=leave' },
  ];
  for (const action of cases) {
    let calls = 0;
    const response = await handleContextAction(request(action.fields), origin, { getIdentity: async () => identity, select,
      api: async (path, init) => { calls++; assert.equal(path, action.path); assert.deepEqual(init, { method: action.method, ...(action.body ? { body: action.body } : {}) });
        return Response.json(action.reply); } });
    assert.equal(calls, 1); assert.equal(response.status, 303); assert.equal(response.headers.get('location'), origin + action.destination);
    assert.match(response.headers.get('cache-control')!, /private.*no-store/); assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    for (const reply of [{}, { ...action.reply, id: 'https://attacker.invalid' }, { ...action.reply, personId: organizationId }]) {
      if (reply.id !== undefined && action.fields.intent !== 'create' && action.fields.intent !== 'invite') continue;
      if (reply.personId !== undefined && !['invite', 'role', 'remove', 'leave'].includes(action.fields.intent!)) continue;
      const uncertain = await handleContextAction(request(action.fields), origin, { getIdentity: async () => identity, select, api: async () => Response.json(reply) });
      const detail = action.fields.organizationId ? `/organizations/${organizationId}` : '/contexts';
      assert.equal(uncertain.headers.get('location'), origin + detail + '?error=action_unconfirmed');
    }
  }
});

test('CSRF, stale account, exact fields, bounded encoding and claimed leave scope are checked before any action', async () => {
  let calls = 0; const api = async () => { calls++; throw new Error('Must not act'); };
  const valid = { intent: 'invite', organizationId, personId: target, role: 'member' };
  for (const attacker of ['', 'null', 'https://attacker.invalid']) assert.equal((await handleContextAction(request(valid, { origin: attacker }), origin, { getIdentity: async () => identity, api, select })).status, 403);
  assert.equal((await handleContextAction(request(valid, {}, 'GET'), origin, { getIdentity: async () => identity, api, select })).status, 405);
  for (const state of ['signed-out', 'restricted', 'unavailable'] as const) {
    const response = await handleContextAction(request(valid), origin, { getIdentity: async () => ({ state }), api, select });
    assert.equal(response.status, state === 'signed-out' ? 303 : state === 'restricted' ? 403 : 503);
    if (state === 'signed-out') assert.equal(response.headers.get('location'), notSaved(origin, `/organizations/${organizationId}`));
  }
  const bodies: Array<Record<string, string> | URLSearchParams> = [
    { ...valid, role: 'owner' }, { ...valid, personId: 'person@example.test' }, { ...valid, organizationId: '../admin' },
    { ...valid, actor: personId }, { ...valid, auth: 'bearer' }, { ...valid, returnTo: 'https://attacker.invalid' },
    { intent: 'leave', organizationId, personId: target }, { intent: 'remove', organizationId, personId },
    { ...valid, expectedRole: 'member' }, { ...valid, intent: 'role', expectedRole: '' }, { ...valid, intent: 'role', expectedRole: 'root' },
    { intent: 'create', name: 'Bad\nname' }, { intent: 'create', name: 'a' }, { intent: '__proto__' },
  ];
  for (const field of ['intent', 'organizationId', 'personId', 'role']) {
    const duplicate = new URLSearchParams(valid); duplicate.append(field, duplicate.get(field)!); bodies.push(duplicate);
    const missing = new URLSearchParams(valid); missing.delete(field); bodies.push(missing);
  }
  for (const body of bodies) assert.equal((await handleContextAction(request(body), origin, { getIdentity: async () => identity, api, select })).status, 400);
  for (const type of ['application/json', 'text/plain', 'multipart/form-data; boundary=x']) assert.equal((await handleContextAction(request(valid, { 'content-type': type }), origin, { getIdentity: async () => identity, api, select })).status, 400);
  assert.equal((await handleContextAction(request('x'.repeat(4097)), origin, { getIdentity: async () => identity, api, select })).status, 400);
  assert.equal((await handleContextAction(request(new Uint8Array([0xc3, 0x28])), origin, { getIdentity: async () => identity, api, select })).status, 400);
  assert.equal(calls, 0);
});

test('context selection uses the current person and live own memberships, never submitted authority', async () => {
  let selections = 0;
  const context = { person: { id: personId }, contexts: [{ type: 'personal' }, { type: 'organization', id: organizationId, name: 'Own organization', role: 'member' }], invitations: [] };
  for (const org of ['', organizationId.toUpperCase()]) {
    const response = await handleContextAction(request({ intent: 'select', ...(org ? { organizationId: org } : {}) }), origin, {
      getIdentity: async () => identity, api: async path => { assert.equal(path, '/v1/contexts'); return Response.json(context); },
      select: async (person, selected) => { selections++; assert.equal(person, personId); assert.equal(selected, org.toLowerCase()); return new Response(null, { status: 303 }); },
    });
    assert.equal(response.status, 303);
  }
  for (const source of [{ ...context, person: { id: target } }, { ...context, contexts: [{ type: 'personal' }] }]) {
    const result = await handleContextAction(request({ intent: 'select', organizationId }), origin, { getIdentity: async () => identity,
      api: async () => Response.json(source), select: async () => { throw new Error('Must not select an unconfirmed membership'); } });
    assert.equal(result.status, source.person.id === personId ? 400 : 303);
  }
  assert.equal(selections, 2);
});

test('changed authority, last-owner failures and uncertain upstream data have safe recovery without false success', async () => {
  const fields = { intent: 'leave', organizationId, personId };
  for (const response of [Response.json({ error: 'secret-provider-value' }, { status: 503 }), new Response('not json'), Response.json({ personId, status: 'removed' })]) {
    const result = await handleContextAction(request(fields), origin, { getIdentity: async () => identity, select, api: async () => response });
    assert.equal(result.headers.get('location'), `${origin}/organizations/${organizationId}?error=action_unconfirmed`);
    assert(!(result.headers.get('location') ?? '').includes('secret-provider-value'));
  }
  const last = await handleContextAction(request(fields), origin, { getIdentity: async () => identity, select,
    api: async () => Response.json({ error: 'last_owner' }, { status: 409 }) });
  assert.equal(last.headers.get('location'), `${origin}/organizations/${organizationId}?error=last_owner`);
  const stale = await handleContextAction(request(fields), origin, { getIdentity: async () => identity, select, api: async () => Response.json({ error: 'stale_member_role' }, { status: 409 }) });
  assert.equal(stale.headers.get('location'), `${origin}/organizations/${organizationId}?error=stale_member_role`);
  assert.match(contextError('stale_member_role')!, /was not saved/);
  const expired = await handleContextAction(request(fields), origin, { getIdentity: async () => identity, select, api: async () => new Response(null, { status: 401 }) });
  assert.equal(expired.headers.get('location'), notSaved(origin, `/organizations/${organizationId}`));
  const blocked = await handleContextAction(request(fields), origin, { getIdentity: async () => identity, select, api: async () => new Response(null, { status: 403 }) });
  assert.equal(blocked.status, 403);
  const outage = await handleContextAction(request(fields), origin, { getIdentity: async () => identity, select, api: async () => { throw new Error('private network detail'); } });
  assert.equal(outage.headers.get('location'), `${origin}/organizations/${organizationId}?error=action_unconfirmed`);
});

test('legacy organization actions require completed replies rather than accepted or partial success', async () => {
  const actions: Array<{ fields: Record<string, string>; reply: object }> = [
    { fields: { intent: 'create', name: 'New organization' }, reply: { id: organizationId, name: 'New organization', role: 'owner' } },
    { fields: { intent: 'invite', organizationId, personId: target, role: 'member' }, reply: { id: invitationId, organizationId, personId: target, role: 'member' } },
    ...['accept', 'decline'].map(intent => ({ fields: { intent, invitationId }, reply: { organizationId, accepted: intent === 'accept' } })),
    { fields: { intent: 'revoke', organizationId, invitationId }, reply: { revoked: true } },
    { fields: { intent: 'role', organizationId, personId: target, role: 'administrator' }, reply: { personId: target, role: 'administrator' } },
    { fields: { intent: 'remove', organizationId, personId: target }, reply: { personId: target, status: 'removed' } },
    { fields: { intent: 'leave', organizationId, personId }, reply: { personId, status: 'left' } },
  ];
  for (const action of actions) {
    for (const status of [202, 206]) {
      let writes = 0;
      const result = await handleContextAction(request(action.fields), origin, { getIdentity: async () => identity, select,
        api: async () => { writes++; return Response.json(action.reply, { status }); } });
      const destination = new URL(result.headers.get('location')!);
      assert.equal(destination.searchParams.get('notice'), null, `${action.fields.intent}/${status}`);
      assert.equal(destination.searchParams.get('error'), 'action_unconfirmed');
      assert.equal(writes, 1, 'An uncertain action is never automatically submitted again');
    }
    if (['create', 'invite', 'accept', 'decline'].includes(action.fields.intent!)) {
      const result = await handleContextAction(request(action.fields), origin, { getIdentity: async () => identity, select,
        api: async () => Response.json(action.reply, { status: 201 }) });
      assert.equal(new URL(result.headers.get('location')!).searchParams.get('error'), null, 'Native POST201 is a completed reply');
    }
  }
});

test('context selection requires a completed current read before writing the context cookie', async () => {
  const context = { person: { id: personId }, contexts: [{ type: 'personal' },
    { type: 'organization', id: organizationId, name: 'Own organization', role: 'member' }], invitations: [] };
  for (const status of [202, 206]) {
    let selections = 0;
    const response = await handleContextAction(request({ intent: 'select', organizationId }), origin, {
      getIdentity: async () => identity, api: async () => Response.json(context, { status }),
      select: async () => { selections++; return new Response(null, { status: 303 }); },
    });
    assert.equal(selections, 0);
    assert.equal(new URL(response.headers.get('location')!).searchParams.get('error'), 'identity_unavailable');
  }
});
