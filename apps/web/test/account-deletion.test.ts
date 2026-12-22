import assert from 'node:assert/strict';
import test from 'node:test';
import { accountDeletionContract, handleAccountDeletionAction, parseAccountDeletion } from '../lib/account-deletion';
import { adminDeletionRequestsContract, handleDeletionDecision, handleDeletionFulfilment, parseAdminDeletionRequests } from '../lib/admin-deletion-requests';

const origin = 'https://accesslobby.example.test';
const personId = 'c76d5f6b-f8f6-413b-b06b-19bfc95ff187';
const requestId = '18b72d01-8ac8-4afe-b75b-779c2ec09745';
const identity = { state: 'ready', person: { id: personId, status: 'active' } } as const;
const open = { id: requestId, status: 'requested', requestedAt: '2026-12-17T21:00:00.000Z', dueAt: '2027-01-16T21:00:00.000Z', closedAt: null };
const post = (fields: Record<string, string>, path: string, from: string | null = origin) => new Request(`${origin}${path}`, { method: 'POST',
  headers: { ...(from ? { origin: from } : {}), 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields) });
const notice = (response: Response) => new URL(response.headers.get('location')!, origin).searchParams.get('notice');

test('the deletion status parser accepts only a consistent request', () => {
  assert.deepEqual(parseAccountDeletion({ contract: accountDeletionContract, dueDays: 30, request: null }), { dueDays: 30, request: null });
  assert.deepEqual(parseAccountDeletion({ contract: accountDeletionContract, dueDays: 30, request: open })?.request, open);
  assert.equal(parseAccountDeletion({ contract: accountDeletionContract, dueDays: 30, request: { ...open, closedAt: open.requestedAt } }), null);
  assert.equal(parseAccountDeletion({ contract: 'other', dueDays: 30, request: null }), null);
});

test('a person requests deletion only with a ticked confirmation, from this site, and the result is reported truthfully', async () => {
  let sent: { path: string; body: object } | null = null;
  const api = (reply: object, status = 200) => async (path: string, init: { method: string; body: object }) => { sent = { path, body: init.body }; return Response.json(reply, { status }); };
  const deps = (reply: object, status = 200) => ({ getIdentity: async () => identity, api: api(reply, status) });
  const created = { contract: accountDeletionContract, dueDays: 30, request: open, changed: true };
  assert.equal((await handleAccountDeletionAction(post({ intent: 'request-deletion', confirmDeletion: 'yes' }, '/identity/deletion/action', 'https://evil.example'), origin, deps(created))).status, 403);
  assert.equal(notice(await handleAccountDeletionAction(post({ intent: 'request-deletion' }, '/identity/deletion/action'), origin, deps(created))), 'invalid_deletion_request');
  assert.equal(sent, null);
  const ok = await handleAccountDeletionAction(post({ intent: 'request-deletion', confirmDeletion: 'yes' }, '/identity/deletion/action'), origin, deps(created));
  assert.equal(notice(ok), 'deletion_requested'); assert.deepEqual(sent, { path: '/v1/account/deletion-request', body: { confirm: true } });
  assert.match(ok.headers.get('location')!, /#your-data$/);
  assert.equal(notice(await handleAccountDeletionAction(post({ intent: 'request-deletion', confirmDeletion: 'yes' }, '/identity/deletion/action'), origin,
    deps({ ...created, changed: false }))), 'deletion_unchanged');
  const cancel = await handleAccountDeletionAction(post({ intent: 'cancel-deletion', requestId }, '/identity/deletion/action'), origin,
    deps({ ...created, request: { ...open, status: 'cancelled', closedAt: '2026-12-17T22:00:00.000Z' } }));
  assert.equal(notice(cancel), 'deletion_cancelled'); assert.deepEqual(sent, { path: '/v1/account/deletion-request/cancel', body: { requestId } });
  assert.equal(notice(await handleAccountDeletionAction(post({ intent: 'cancel-deletion', requestId }, '/identity/deletion/action'), origin,
    deps({ error: 'deletion_request_closed' }, 409))), 'deletion_request_closed');
  assert.equal(notice(await handleAccountDeletionAction(post({ intent: 'cancel-deletion', requestId }, '/identity/deletion/action'), origin,
    deps({ contract: accountDeletionContract, dueDays: 30, request: open, changed: true }))), 'deletion_unavailable', 'A reply that does not show a cancellation is not reported as one');
  assert.equal((await handleAccountDeletionAction(post({ intent: 'cancel-deletion', requestId: 'x' }, '/identity/deletion/action'), origin, deps(created))).status, 400);
  const signedOut = await handleAccountDeletionAction(post({ intent: 'request-deletion', confirmDeletion: 'yes' }, '/identity/deletion/action'), origin,
    { getIdentity: async () => ({ state: 'signed-out' }) as never, api: api(created) });
  assert.equal(signedOut.status, 303); assert.doesNotMatch(signedOut.headers.get('location')!, /notice=deletion_requested/);
});

const access = (managePeople: boolean) => ({ state: 'ready' as const, access: { contract: 'accesslobby.operator.v0.1', roles: [],
  capabilities: { read: true, reviewApplications: false, managePeople, activateApplications: false, manageRoles: false, manageGovernanceRoles: false, manageRegistration: false } } as never });

test('only an identity operator decides; the decision and reference reach the API and the reply decides the notice', async () => {
  let sent: { path: string; body: object } | null = null;
  const api = (reply: object, status = 200) => async (path: string, init: { method: string; body: object }) => { sent = { path, body: init.body }; return Response.json(reply, { status }); };
  const done = { contract: adminDeletionRequestsContract, changed: true, request: { ...open, status: 'completed', closedAt: '2026-12-17T22:00:00.000Z', personId } };
  const form = { requestId, decision: 'completed', reference: 'ticket:del-1' };
  assert.equal((await handleDeletionDecision(post(form, '/admin/deletion-requests/action'), origin, { getAccess: async () => access(false), api: api(done) })).status, 403);
  assert.equal(sent, null);
  assert.equal(notice(await handleDeletionDecision(post({ ...form, reference: 'free text' }, '/admin/deletion-requests/action'), origin,
    { getAccess: async () => access(true), api: api(done) })), 'invalid_deletion_decision');
  assert.equal((await handleDeletionDecision(post({ ...form, decision: 'deleted' }, '/admin/deletion-requests/action'), origin, { getAccess: async () => access(true), api: api(done) })).status, 400);
  const ok = await handleDeletionDecision(post(form, '/admin/deletion-requests/action'), origin, { getAccess: async () => access(true), api: api(done) });
  assert.equal(notice(ok), 'completed');
  assert.deepEqual(sent, { path: `/v1/admin/deletion-requests/${requestId}/decision`, body: { decision: 'completed', reference: 'ticket:del-1' } });
  assert.equal(notice(await handleDeletionDecision(post(form, '/admin/deletion-requests/action'), origin,
    { getAccess: async () => access(true), api: api({ error: 'protected_operator_person' }, 409) })), 'protected_operator_person');
  assert.equal(notice(await handleDeletionDecision(post(form, '/admin/deletion-requests/action'), origin,
    { getAccess: async () => access(true), api: api({ ...done, request: { ...done.request, status: 'declined' } }) })), 'unavailable');
});

test('the operator queue parser refuses malformed rows', () => {
  const row = { ...open, personId, personStatus: 'active', protectedOperator: false, organizationCount: 1, ownedOrganizationCount: 0,
    applicationCount: 0, closedBy: null, reference: null };
  const value = { contract: adminDeletionRequestsContract, status: 'requested', canManage: true, dueDays: 30, requests: [row], nextCursor: null };
  assert.equal(parseAdminDeletionRequests(value)?.requests.length, 1);
  assert.equal(parseAdminDeletionRequests({ ...value, requests: [{ ...row, personId: 'x' }] }), null);
  assert.equal(parseAdminDeletionRequests({ ...value, nextCursor: 'drop table' }), null);
});

const closedRow = { ...open, status: 'completed', closedAt: '2026-12-17T22:00:00.000Z', personId, personStatus: 'suspended', protectedOperator: false,
  organizationCount: 0, ownedOrganizationCount: 0, applicationCount: 0, closedBy: personId, reference: 'ticket:del-1' };
const binding = { issuer: 'https://id.example.test/realms/a', subject: 'sub-1', confirmedAt: null, confirmation: null };

test('a removal reads as verified only when every binding is confirmed and no link is left outside them (DAT-002)', () => {
  const page = (fulfilment: unknown, status = 'unverified') => parseAdminDeletionRequests({ contract: adminDeletionRequestsContract, status, canManage: true,
    dueDays: 30, requests: [{ ...closedRow, fulfilment }], nextCursor: null });
  assert.equal(page({ state: 'iam_pending', verifiedAt: null, unboundLink: false, bindings: [binding] })?.requests[0]?.fulfilment?.state, 'iam_pending');
  const confirmed = { ...binding, confirmedAt: '2026-12-22T01:00:00.000Z', confirmation: 'kc:removed-1' };
  assert.equal(page({ state: 'verified', verifiedAt: '2026-12-22T01:00:00.000Z', unboundLink: false, bindings: [confirmed] })?.requests[0]?.fulfilment?.state, 'verified');
  assert.equal(page({ state: 'verified', verifiedAt: '2026-12-22T01:00:00.000Z', unboundLink: false, bindings: [binding] }), null, 'An unconfirmed binding is never verified');
  assert.equal(page({ state: 'verified', verifiedAt: '2026-12-22T01:00:00.000Z', unboundLink: true, bindings: [confirmed] }), null, 'An uncaptured link is never verified');
  assert.equal(page({ state: 'verified', verifiedAt: '2026-12-22T01:00:00.000Z', unboundLink: false, bindings: [] }), null, 'No evidence is never verified');
  assert.equal(page({ state: 'legacy_unknown', verifiedAt: null, unboundLink: false, bindings: [] })?.requests[0]?.fulfilment?.state, 'legacy_unknown');
  assert.equal(page(null), null, 'A completed request always carries its removal state');
  assert.equal(page({ state: 'deleted', verifiedAt: null, unboundLink: false, bindings: [] }), null);
});

test('recording a removal sends the exact binding and reports only what the reply shows (DAT-002)', async () => {
  let sent: { path: string; body: object } | null = null;
  const api = (reply: object, status = 200) => async (path: string, init: { method: string; body: object }) => { sent = { path, body: init.body }; return Response.json(reply, { status }); };
  const reply = (state: string, changed = true, bindings: object[] = [{ ...binding, confirmedAt: '2026-12-22T01:00:00.000Z', confirmation: 'kc:removed-1' }]) =>
    ({ contract: adminDeletionRequestsContract, changed, request: { ...closedRow }, fulfilment: { state, verifiedAt: state === 'verified' ? '2026-12-22T01:00:00.000Z' : null, unboundLink: false, bindings } });
  const form = { requestId, intent: 'confirm', issuer: binding.issuer, subject: binding.subject, confirmation: 'kc:removed-1' };
  const path = '/admin/deletion-requests/fulfilment';
  assert.equal((await handleDeletionFulfilment(post(form, path), origin, { getAccess: async () => access(false), api: api(reply('verified')) })).status, 403);
  assert.equal(sent, null);
  assert.equal((await handleDeletionFulfilment(post(form, path, 'https://evil.example'), origin, { getAccess: async () => access(true), api: api(reply('verified')) })).status, 403);
  assert.equal((await handleDeletionFulfilment(post({ ...form, intent: 'erase' }, path), origin, { getAccess: async () => access(true), api: api(reply('verified')) })).status, 400);
  assert.equal(notice(await handleDeletionFulfilment(post({ ...form, confirmation: 'free text' }, path), origin, { getAccess: async () => access(true), api: api(reply('verified')) })), 'invalid_deletion_fulfilment');
  assert.equal(notice(await handleDeletionFulfilment(post(form, path), origin, { getAccess: async () => access(true), api: api(reply('verified')) })), 'verified');
  assert.deepEqual(sent, { path: `/v1/admin/deletion-requests/${requestId}/fulfilment`, body: { issuer: binding.issuer, subject: binding.subject, confirmation: 'kc:removed-1' } });
  assert.equal(notice(await handleDeletionFulfilment(post(form, path), origin, { getAccess: async () => access(true),
    api: api(reply('iam_pending', true, [{ ...binding, confirmedAt: '2026-12-22T01:00:00.000Z', confirmation: 'kc:removed-1' }, { ...binding, subject: 'sub-2' }])) })), 'binding_confirmed');
  assert.equal(notice(await handleDeletionFulfilment(post(form, path), origin, { getAccess: async () => access(true), api: api(reply('verified', false)) })), 'fulfilment_unchanged');
  assert.equal(notice(await handleDeletionFulfilment(post(form, path), origin, { getAccess: async () => access(true), api: api({ error: 'deletion_binding_confirmed' }, 409) })), 'deletion_binding_confirmed');
  assert.equal(notice(await handleDeletionFulfilment(post(form, path), origin, { getAccess: async () => access(true),
    api: api({ ...reply('verified'), fulfilment: { state: 'verified', verifiedAt: '2026-12-22T01:00:00.000Z', unboundLink: false, bindings: [binding] } }) })), 'unavailable', 'A reply that contradicts itself is not reported as verified');
  const capture = await handleDeletionFulfilment(post({ requestId, intent: 'capture', reference: 'ticket:del-2' }, path), origin,
    { getAccess: async () => access(true), api: api(reply('iam_pending', true, [binding])) });
  assert.equal(notice(capture), 'captured'); assert.deepEqual((sent as { body: object } | null)?.body, { capture: true, reference: 'ticket:del-2' });
  assert.equal((await handleDeletionFulfilment(post({ requestId, intent: 'capture', reference: 'ticket:del-2', issuer: 'x' }, path), origin,
    { getAccess: async () => access(true), api: api(reply('iam_pending')) })).status, 400);
});
