import assert from 'node:assert/strict';
import { test } from 'node:test';
import { handleOrganizationInvitationAction } from '../lib/organization-invitation-action';
import type { CurrentIdentityResult } from '../lib/current-identity-model';

const origin = 'https://accesslobby.example.test', org = '11111111-1111-4111-8111-111111111111',
  person = '22222222-2222-4222-8222-222222222222', target = '33333333-3333-4333-8333-333333333333',
  oldId = '44444444-4444-4444-8444-444444444444', newId = '55555555-5555-4555-8555-555555555555';
const identity: CurrentIdentityResult = { state: 'ready', person: { id: person, status: 'active' } };
const request = (fields: Record<string, string>, sourceOrigin = origin) => new Request(origin + `/organizations/${org}/invitations/action`,
  { method: 'POST', headers: { origin: sourceOrigin, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields) });
const source = (patch = {}) => ({ contract: 'accesslobby.organization-invitations.v0.1', person: { id: person }, organizationId: org,
  viewerRole: 'owner', asOf: '2026-12-01T01:00:00.000Z', nextCursor: null, invitations: [{ id: oldId, personId: target, role: 'member',
    status: 'pending', pendingExpired: true, expiresAt: '2026-11-30T01:00:00.000Z', createdAt: '2026-11-23T01:00:00.000Z',
    decidedAt: null, canReplace: true, canRevoke: false, ...patch }] });
const replacement = { intent: 'replace', invitationId: oldId, personId: target, role: 'member', confirmReplacement: 'yes' };

test('replacement requires deliberate confirmation and exact current manager-visible source before one create', async () => {
  const calls: { path: string; init?: { method?: string; body?: object } }[] = [];
  const result = await handleOrganizationInvitationAction(request(replacement), origin, org, { getIdentity: async () => identity,
    api: async (path, init) => { calls.push({ path, init }); return init?.method === 'POST'
      ? Response.json({ id: newId, organizationId: org, personId: target, role: 'member' }, { status: 201 }) : Response.json(source()); } });
  assert.equal(result.status, 303);
  assert.equal(result.headers.get('location'), `${origin}/organizations/${org}?section=invitations&invitationId=${newId}`);
  assert.equal(result.headers.get('cache-control'), 'private, no-store, max-age=0');
  assert.equal(calls.length, 2);
  assert.equal(calls[0]!.path, `/v1/organizations/${org}/invitations?invitationId=${oldId}`);
  assert.deepEqual(calls[1], { path: `/v1/organizations/${org}/invitations`, init: { method: 'POST', body: { personId: target, role: 'member' } } });
  for (const patch of [{ canReplace: false }, { personId: person }, { role: 'administrator' }]) {
    let writes = 0;
    const refused = await handleOrganizationInvitationAction(request(replacement), origin, org, { getIdentity: async () => identity,
      api: async (_path, init) => { if (init?.method === 'POST') writes++; return Response.json(source(patch)); } });
    assert.equal(writes, 0); assert.equal(new URL(refused.headers.get('location')!).searchParams.get('error'), 'replacement_unavailable');
  }
});

test('create and revoke acknowledgements identify stored records without query-string success claims or automatic retries', async () => {
  let calls = 0;
  const created = await handleOrganizationInvitationAction(request({ intent: 'create', personId: target, role: 'member' }), origin, org,
    { getIdentity: async () => identity, api: async () => { calls++; return Response.json({ id: newId, organizationId: org, personId: target, role: 'member' }); } });
  assert.equal(calls, 1); assert.equal(new URL(created.headers.get('location')!).searchParams.get('notice'), null);
  const revoked = await handleOrganizationInvitationAction(request({ intent: 'revoke', invitationId: oldId }), origin, org,
    { getIdentity: async () => identity, api: async (_path, init) => { assert.equal(init?.method, 'DELETE'); return Response.json({ revoked: true }); } });
  assert.equal(new URL(revoked.headers.get('location')!).searchParams.get('invitationId'), oldId);
  for (const reply of [{ id: newId, organizationId: org, personId: person, role: 'member' }, { id: newId, organizationId: target, personId: target, role: 'member' }, {}]) {
    calls = 0;
    const uncertain = await handleOrganizationInvitationAction(request({ intent: 'create', personId: target, role: 'member' }), origin, org,
      { getIdentity: async () => identity, api: async () => { calls++; return Response.json(reply); } });
    assert.equal(calls, 1); assert.equal(new URL(uncertain.headers.get('location')!).searchParams.get('error'), 'action_unconfirmed');
  }
});

test('native invitation actions reject hostile forms and preserve only fixed organization GET continuation after sign-in', async () => {
  let calls = 0;
  const dependencies = { getIdentity: async () => identity, api: async () => { calls++; return Response.json({}); } };
  const invalidForms: Record<string, string>[] = [{ ...replacement, confirmReplacement: 'no' }, { ...replacement, role: 'owner' }, { ...replacement, extra: 'x' },
    { intent: 'replace', invitationId: oldId, personId: target, role: 'member' }, { intent: 'revoke', invitationId: '../other' }];
  for (const fields of invalidForms) {
    assert.equal((await handleOrganizationInvitationAction(request(fields), origin, org, dependencies)).status, 400);
  }
  assert.equal((await handleOrganizationInvitationAction(request(replacement, 'https://outside.invalid'), origin, org, dependencies)).status, 403);
  assert.equal((await handleOrganizationInvitationAction(request(replacement), origin, '../other', dependencies)).status, 404);
  const repeated = request(replacement); const body = await repeated.text();
  assert.equal((await handleOrganizationInvitationAction(new Request(repeated.url, { method: 'POST', headers: repeated.headers,
    body: body + '&personId=' + target }), origin, org, dependencies)).status, 400);
  assert.equal(calls, 0);
  const signedOut = await handleOrganizationInvitationAction(request(replacement), origin, org,
    { ...dependencies, getIdentity: async () => ({ state: 'signed-out' }) });
  const url = new URL(signedOut.headers.get('location')!);
  assert.equal(url.origin, origin); assert.equal(url.pathname, '/auth/login'); assert.equal(url.searchParams.get('returnTo'), `/organizations/${org}`);
  assert.equal(calls, 0);
});

test('unavailable or forbidden source data never submits replacement and an unknown delivery outcome never resends', async () => {
  for (const response of [Response.json({}, { status: 503 }), Response.json({}, { status: 403 }), Response.json({ contract: 'unexpected' })]) {
    let writes = 0;
    await handleOrganizationInvitationAction(request(replacement), origin, org, { getIdentity: async () => identity,
      api: async (_path, init) => { if (init?.method === 'POST') writes++; return response.clone(); } });
    assert.equal(writes, 0);
  }
  let writes = 0;
  const uncertain = await handleOrganizationInvitationAction(request(replacement), origin, org, { getIdentity: async () => identity,
    api: async (_path, init) => { if (init?.method === 'POST') { writes++; throw new Error('private timeout'); } return Response.json(source()); } });
  assert.equal(writes, 1); assert.equal(new URL(uncertain.headers.get('location')!).searchParams.get('error'), 'action_unconfirmed');
});
