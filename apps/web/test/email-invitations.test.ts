import assert from 'node:assert/strict';
import { test } from 'node:test';
import { handleEmailInvitationAction } from '../lib/email-invitation-action';
import { emailInvitationFilters, emailInvitationsHref, loadEmailInvitations, parseEmailInvitations } from '../lib/email-invitations';
import type { CurrentIdentityResult } from '../lib/current-identity-model';

const origin = 'https://accesslobby.example.test', org = '11111111-1111-4111-8111-111111111111',
  person = '22222222-2222-4222-8222-222222222222', invitation = '33333333-3333-4333-8333-333333333333';
const identity: CurrentIdentityResult = { state: 'ready', person: { id: person, status: 'active' } };
const item = { id: invitation, email: 'ada@example.test', role: 'member', status: 'pending', createdAt: '2026-12-22T10:00:00.000Z',
  expiresAt: '2026-12-29T10:00:00.000Z', decidedAt: null, delivery: 'queued', memberPersonId: null, canRevoke: true };
const page = (patch = {}, row = {}) => ({ contract: 'accesslobby.organization-email-invitations.v0.1', organizationId: org,
  viewerRole: 'owner', emailDelivery: 'on', nextCursor: null, invitations: [{ ...item, ...row }], ...patch });
const request = (body: URLSearchParams | Record<string, string>, sourceOrigin = origin) =>
  new Request(`${origin}/organizations/${org}/email-invitations/action`, { method: 'POST',
    headers: { origin: sourceOrigin, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body) });
const create = { intent: 'create', email: ' ada@example.test ', role: 'member' };

test('only a complete answer for this organization is shown', () => {
  assert.equal(parseEmailInvitations(page(), org)?.invitations[0]?.email, 'ada@example.test');
  assert.equal(parseEmailInvitations(page({}, { email: null, status: 'accepted', memberPersonId: person }), org)?.invitations[0]?.email, null);
  for (const value of [null, page({ organizationId: person }), page({ contract: 'other' }), page({ viewerRole: 'member' }), page({ emailDelivery: 'maybe' }),
    page({ nextCursor: 'next' }), page({}, { role: 'owner' }), page({}, { status: 'opened' }), page({}, { delivery: 'read' }), page({}, { expiresAt: 'soon' }),
    page({}, { canRevoke: 'yes' }), page({ invitations: Array(26).fill(item) })]) assert.equal(parseEmailInvitations(value, org), null);
});

test('filters accept only known states, and an address never belongs in a link', () => {
  assert.deepEqual(emailInvitationFilters({ status: 'revoked', after: invitation }), { status: 'revoked', after: invitation });
  assert.deepEqual(emailInvitationFilters({ status: '' }), {});
  for (const value of [{ status: 'opened' }, { after: 'x' }, { email: 'ada@example.test' }, { status: ['pending', 'revoked'] }]) assert.equal(emailInvitationFilters(value), null);
  assert.equal(emailInvitationsHref(org, { status: 'expired' }), `/organizations/${org}?section=email-invitations&status=expired`);
});

test('an unavailable list is never shown as empty', async () => {
  const load = (response: () => Response) => loadEmailInvitations(org, {}, async () => response());
  assert.equal((await load(() => Response.json(page({ invitations: [] })))).state, 'ready');
  assert.equal((await load(() => Response.json({}, { status: 401 }))).state, 'signed-out');
  assert.equal((await load(() => Response.json({}, { status: 403 }))).state, 'forbidden');
  assert.equal((await load(() => Response.json({}, { status: 503 }))).state, 'unavailable');
  assert.equal((await load(() => Response.json({ invitations: [] }))).state, 'unavailable');
  assert.equal((await load(() => { throw new Error('offline'); })).state, 'unavailable');
});

test('inviting and withdrawing make one call and return to the stored list without the address', async () => {
  const calls: { path: string; init: { method: string; body?: object } }[] = [];
  const run = (fields: Record<string, string>, reply: object, status = 200) => handleEmailInvitationAction(request(fields), origin, org,
    { getIdentity: async () => identity, api: async (path, init) => { calls.push({ path, init }); return Response.json(reply, { status }); } });
  const list = `${origin}/organizations/${org}?section=email-invitations`;
  const created = await run(create, { id: invitation, organizationId: org }, 201);
  assert.equal(created.status, 303); assert.equal(created.headers.get('location'), list);
  assert.match(created.headers.get('cache-control')!, /no-store/);
  assert.deepEqual(calls, [{ path: `/v1/organizations/${org}/email-invitations`, init: { method: 'POST', body: { email: 'ada@example.test', role: 'member' } } }]);
  assert.equal((await run({ intent: 'revoke', invitationId: invitation }, { revoked: true })).headers.get('location'), `${list}&notice=email_withdrawn`);
  assert.deepEqual(calls[1], { path: `/v1/organizations/${org}/email-invitations/${invitation}`, init: { method: 'DELETE' } });
  // An answer that does not confirm the change is never presented as done.
  assert.equal((await run(create, {}, 201)).headers.get('location'), `${list}&error=action_unconfirmed`);
  assert.equal((await run({ intent: 'revoke', invitationId: invitation }, {})).headers.get('location'), `${list}&error=action_unconfirmed`);
  for (const code of ['email_invitation_pending', 'daily_invitation_limit', 'pending_invitation_limit', 'cannot_invite_self']) {
    assert.equal((await run(create, { error: code }, 409)).headers.get('location'), `${list}&error=${code}`);
  }
  assert.equal((await run(create, { error: 'something_new' }, 500)).headers.get('location'), `${list}&error=action_unconfirmed`);
  assert.equal((await run(create, { error: 'rate_limited' }, 429)).headers.get('location'), `${list}&error=too_many_changes`);
  assert.equal(new URL((await run(create, {}, 401)).headers.get('location')!).pathname, '/auth/login');
});

test('a changed, repeated, foreign or signed-out form changes nothing', async () => {
  let calls = 0;
  const dependencies = { getIdentity: async () => identity, api: async () => { calls++; return Response.json({}); } };
  const repeated = new URLSearchParams(create); repeated.append('email', 'eve@example.test');
  const forms: (URLSearchParams | Record<string, string>)[] = [repeated, { ...create, role: 'owner' }, { ...create, extra: 'x' }, { intent: 'create', role: 'member' },
    { intent: 'constructor' }, { intent: 'revoke', invitationId: '../other' }, { intent: 'revoke', invitationId: invitation, email: 'a@b.test' }];
  for (const form of forms) assert.equal((await handleEmailInvitationAction(request(form), origin, org, dependencies)).status, 400);
  assert.equal((await handleEmailInvitationAction(request(create, 'https://attacker.example'), origin, org, dependencies)).status, 403);
  assert.equal((await handleEmailInvitationAction(request(create), origin, '../x', dependencies)).status, 404);
  assert.equal(new URL((await handleEmailInvitationAction(request({ ...create, email: ' ' }), origin, org, dependencies)).headers.get('location')!)
    .searchParams.get('error'), 'invalid_email_invitation');
  const signedOut = await handleEmailInvitationAction(request(create), origin, org, { ...dependencies, getIdentity: async () => ({ state: 'signed-out' }) });
  assert.equal(new URL(signedOut.headers.get('location')!).searchParams.get('returnTo'), `/organizations/${org}`);
  assert.equal(calls, 0);
});
