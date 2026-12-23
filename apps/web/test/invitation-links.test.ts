import assert from 'node:assert/strict';
import { test } from 'node:test';
import { handleInvitationResponse, invitationInviterAuthorityText, invitationLinkContract, invitationLoginPath, invitationPath, invitationStateMessage,
  invitationStateText, invitationUrl, parseInvitationLink } from '../lib/invitation-links';
import type { CurrentIdentityResult } from '../lib/current-identity-model';

const origin = 'https://account.example.test', id = '11111111-1111-4111-8111-111111111111', org = '22222222-2222-4222-8222-222222222222';
const identity: CurrentIdentityResult = { state: 'ready', person: { id: '33333333-3333-4333-8333-333333333333', status: 'active' } };
const invitation = { id, organizationId: org, organizationName: 'Inviting organization', role: 'member', status: 'pending',
  expiresAt: '2026-12-05T10:00:00.000Z', decidedAt: null };
const payload = { contract: invitationLinkContract, invitation, canRespond: true };
const fields = () => new URLSearchParams({ intent: 'respond-invitation', decision: 'accept', confirmResponse: 'yes' });
const request = (body: BodyInit = fields(), headers: Record<string, string> = {}, method = 'POST') => new Request(`${origin}/invitations/${id}/action`, {
  method, headers: { origin, 'content-type': 'application/x-www-form-urlencoded', ...headers }, ...(method === 'POST' ? { body } : {}),
});

test('invitation URLs are normal canonical paths and login return preserves only the selected opaque ID', () => {
  assert.equal(invitationPath(id.toUpperCase()), `/invitations/${id}`);
  assert.equal(invitationUrl(origin, id), `${origin}/invitations/${id}`);
  assert.equal(invitationLoginPath(id), `/auth/login?returnTo=%2Finvitations%2F${id}`);
  for (const bad of [undefined, null, [], 'person@example.test', `${id}?accept=true`, `https://foreign.invalid/${id}`, `${id}#token`, '../account']) {
    assert.equal(invitationPath(bad), null); assert.equal(invitationLoginPath(bad), null); assert.equal(invitationUrl(origin, bad), null);
  }
  for (const bad of ['javascript:alert(1)', 'https://user:pass@example.test', `${origin}/path`, `${origin}?token=secret`]) assert.equal(invitationUrl(bad, id), null);
});

test('invitation parsing is recipient-bound, narrows data and rejects nonpending actionable states', () => {
  assert.deepEqual(parseInvitationLink(payload, id), { invitation: { ...invitation, organization: null, inviter: null, sameNameAsYours: false, reported: false }, canRespond: true });
  const narrowed = parseInvitationLink({ ...payload, invitedPersonId: 'never-show', invitation: { ...invitation, token: 'private-token', invitedBy: 'private-person' } }, id);
  for (const value of ['never-show', 'private-token', 'private-person']) assert(!JSON.stringify(narrowed).includes(value));
  for (const status of ['expired', 'accepted', 'declined', 'revoked', 'unavailable']) {
    assert.equal(parseInvitationLink({ ...payload, invitation: { ...invitation, status } }, id), null);
    assert(parseInvitationLink({ ...payload, invitation: { ...invitation, status }, canRespond: false }, id));
  }
  for (const bad of [null, [], { ...payload, contract: 'other' }, { ...payload, canRespond: 'yes' },
    { ...payload, invitation: { ...invitation, id: org } }, { ...payload, invitation: { ...invitation, role: 'owner' } },
    { ...payload, invitation: { ...invitation, organizationName: 'Bad\nname' } }, { ...payload, invitation: { ...invitation, status: 'sent_by_email' } },
    { ...payload, invitation: { ...invitation, expiresAt: '2026-02-30T10:00:00.000Z' } }, { ...payload, invitation: { ...invitation, decidedAt: 'yesterday' } }]) {
    assert.equal(parseInvitationLink(bad, id), null);
  }
});

test('an unavailable invitation explains a lost inviter authority precisely and keeps older API wording', () => {
  const unavailable = { ...invitation, status: 'unavailable' };
  const inviter = parseInvitationLink({ ...payload, invitation: { ...unavailable, unavailableReason: 'inviter_authority' }, canRespond: false }, id)!;
  assert.equal(inviter.invitation.unavailableReason, 'inviter_authority');
  assert.equal(invitationStateMessage(inviter.invitation), invitationInviterAuthorityText);
  assert.equal(invitationInviterAuthorityText, 'This invitation is no longer valid. Ask a current owner or administrator to invite you again.');
  const organization = parseInvitationLink({ ...payload, invitation: { ...unavailable, unavailableReason: 'organization' }, canRespond: false }, id)!;
  assert.equal(invitationStateMessage(organization.invitation), invitationStateText.unavailable);
  // An API without the additive reason keeps the earlier organization wording.
  const legacy = parseInvitationLink({ ...payload, invitation: unavailable, canRespond: false }, id)!;
  assert.equal(legacy.invitation.unavailableReason, undefined);
  assert.equal(invitationStateMessage(legacy.invitation), invitationStateText.unavailable);
  for (const status of ['pending', 'expired', 'accepted', 'declined', 'revoked'] as const) {
    assert.equal(invitationStateMessage(parseInvitationLink({ ...payload, invitation: { ...invitation, status }, canRespond: false }, id)!.invitation), invitationStateText[status]);
  }
  // A reason is accepted only on an unavailable invitation and only from the known set.
  for (const bad of [{ ...invitation, status: 'pending', unavailableReason: 'inviter_authority' }, { ...unavailable, unavailableReason: 'deleted' },
    { ...unavailable, unavailableReason: null }]) assert.equal(parseInvitationLink({ ...payload, invitation: bad, canRespond: false }, id), null);
});

test('explicit confirmed native invitation actions send only decision and return to their own safe detail', async () => {
  for (const decision of ['accept', 'decline']) for (const status of [200, 201]) {
    const body = fields(); body.set('decision', decision); let calls = 0;
    const result = await handleInvitationResponse(request(body), origin, id.toUpperCase(), { getIdentity: async () => identity,
      api: async (path, init) => { calls++; assert.equal(path, `/v1/invitations/${id}/respond`);
        assert.deepEqual(init, { method: 'POST', body: { decision } }); return Response.json({ organizationId: org, accepted: decision === 'accept' }, { status }); } });
    assert.equal(calls, 1); assert.equal(result.status, 303);
    assert.equal(result.headers.get('location'), `${origin}/invitations/${id}?notice=${decision === 'accept' ? 'accepted' : 'declined'}`);
    assert.match(result.headers.get('cache-control')!, /private.*no-store/); assert.equal(result.headers.get('x-content-type-options'), 'nosniff');
  }
});

test('invitation actions reject GET, cross-origin requests, unconfirmed or widened fields and malformed bodies', async () => {
  let calls = 0;
  const dependencies = { getIdentity: async () => identity, api: async () => { calls++; throw new Error('must not mutate'); } };
  assert.equal((await handleInvitationResponse(request(fields(), {}, 'GET'), origin, id, dependencies)).status, 405);
  for (const attacker of ['', 'null', 'https://attacker.invalid']) assert.equal((await handleInvitationResponse(request(fields(), { origin: attacker }), origin, id, dependencies)).status, 403);
  assert.equal((await handleInvitationResponse(request(), origin, 'not-an-id', dependencies)).status, 404);
  const invalid: URLSearchParams[] = [];
  for (const key of ['intent', 'decision', 'confirmResponse']) {
    const missing = fields(); missing.delete(key); invalid.push(missing);
    const duplicate = fields(); duplicate.append(key, duplicate.get(key)!); invalid.push(duplicate);
  }
  for (const [key, value] of [['intent', 'accept-on-get'], ['decision', 'join-as-owner'], ['confirmResponse', 'no'], ['personId', org],
    ['invitationId', org], ['token', 'bearer'], ['returnTo', 'https://attacker.invalid'], ['__proto__', 'attack']]) { const body = fields(); body.set(key!, value!); invalid.push(body); }
  for (const body of invalid) assert.equal((await handleInvitationResponse(request(body), origin, id, dependencies)).status, 400);
  for (const type of ['application/json', 'text/plain', 'multipart/form-data; boundary=x'])
    assert.equal((await handleInvitationResponse(request(fields(), { 'content-type': type }), origin, id, dependencies)).status, 400);
  assert.equal((await handleInvitationResponse(request('x'.repeat(4097)), origin, id, dependencies)).status, 400);
  assert.equal((await handleInvitationResponse(request(new Uint8Array([0xc3, 0x28])), origin, id, dependencies)).status, 400);
  assert.equal(calls, 0);
});

test('auth return is legitimate and uncertain or denied replies never invent successful membership', async () => {
  let calls = 0; const api = async () => { calls++; throw new Error('must not mutate'); };
  for (const state of ['signed-out', 'restricted', 'unavailable'] as const) {
    const result = await handleInvitationResponse(request(), origin, id, { getIdentity: async () => ({ state }), api });
    assert.equal(result.status, state === 'signed-out' ? 303 : state === 'restricted' ? 403 : 503);
    if (state === 'signed-out') assert.equal(result.headers.get('location'), `${origin}${invitationLoginPath(id)}`);
  }
  assert.equal(calls, 0);
  for (const response of [Response.json({ organizationId: org, accepted: false }), Response.json({ organizationId: 'not-id', accepted: true }),
    Response.json({ error: 'private-token-value' }, { status: 500 }), new Response('<html>not a result</html>')]) {
    const result = await handleInvitationResponse(request(), origin, id, { getIdentity: async () => identity, api: async () => response });
    assert.equal(result.headers.get('location'), `${origin}/invitations/${id}?notice=unavailable`);
  }
  const expired = await handleInvitationResponse(request(), origin, id, { getIdentity: async () => identity, api: async () => new Response(null, { status: 401 }) });
  assert.equal(expired.headers.get('location'), `${origin}${invitationLoginPath(id)}`);
  const changed = await handleInvitationResponse(request(), origin, id, { getIdentity: async () => identity,
    api: async () => Response.json({ error: 'invitation_not_found' }, { status: 404 }) });
  assert.equal(changed.headers.get('location'), `${origin}/invitations/${id}?notice=invitation_not_found`);
  assert.equal((await handleInvitationResponse(request(), origin, id, { getIdentity: async () => identity, api: async () => new Response(null, { status: 403 }) })).status, 403);
});


test('an accepted-but-incomplete invitation reply cannot claim membership or a completed decline', async () => {
  for (const decision of ['accept', 'decline']) for (const status of [202, 206]) {
    const body = fields(); body.set('decision', decision);
    const result = await handleInvitationResponse(request(body), origin, id, { getIdentity: async () => identity,
      api: async () => Response.json({ organizationId: org, accepted: decision === 'accept' }, { status }) });
    assert.equal(result.headers.get('location'), `${origin}/invitations/${id}?notice=unavailable`);
  }
});
