import assert from 'node:assert/strict';
import { test } from 'node:test';
import { approvalNotices, handleApprovalClose, operatorApprovalsContract, parseOperatorApprovals, parseSecondPerson } from '../lib/operator-approvals';
import { adminDeletionRequestsContract, handleDeletionDecision } from '../lib/admin-deletion-requests';
import { handleRoleChange } from '../lib/platform-governance-action';

const origin = 'https://accesslobby.example.test';
const id = '18b72d01-8ac8-4afe-b75b-779c2ec09745', person = 'c76d5f6b-f8f6-413b-b06b-19bfc95ff187';
const wait = { id, requestedBy: person, requestedAt: '2026-12-22T10:00:00.000Z', expiresAt: '2026-12-29T10:00:00.000Z', reference: 'ticket:1' };
const role = { ...wait, yours: false, canClose: true, kind: 'role_change', details: { personId: person, operation: 'grant', role: 'platform_admin', lastDay: null } };
const list = (requests: object[]) => ({ contract: operatorApprovalsContract, approvalDays: 7, truncated: false, requests });
const post = (fields: Record<string, string>, path: string, from = origin) => new Request(`${origin}${path}`, { method: 'POST',
  headers: { origin: from, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields) });
const notice = (response: Response) => new URL(response.headers.get('location')!).searchParams.get('notice');
const getAccess = async () => ({ state: 'ready' as const, access: { contract: 'accesslobby.operator.v0.1', roles: ['platform_owner'],
  capabilities: { read: true, reviewApplications: false, managePeople: true, activateApplications: false, manageRoles: true, manageGovernanceRoles: true, manageRegistration: false } } as never });
const api = (body: object, status = 200) => async () => Response.json(body, { status });

test('the queue is read only when every request is complete', () => {
  assert.equal(parseOperatorApprovals(list([role]))?.requests[0]?.kind, 'role_change');
  assert.equal(parseOperatorApprovals(list([{ ...role, kind: 'account_deletion', details: { requestId: id, personId: person } }]))?.requests[0]?.kind, 'account_deletion');
  for (const bad of [{ ...role, kind: 'other' }, { ...role, canClose: undefined }, { ...role, requestedBy: 'x' }, { ...role, details: { ...role.details, role: 'root' } },
    { ...role, details: { ...role.details, lastDay: 'soon' } }, { ...role, kind: 'account_deletion' }]) assert.equal(parseOperatorApprovals(list([bad])), null);
  assert.equal(parseOperatorApprovals({ ...list([]), contract: 'other' }), null);
});

test('a malformed second-person answer is an error, never "not needed"', () => {
  assert.equal(parseSecondPerson(null), null);
  assert.deepEqual(parseSecondPerson({ required: true, waiting: null }), { required: true, waiting: null });
  assert.equal(parseSecondPerson({ required: true, waiting: { ...wait, yours: true, same: true } })?.waiting?.yours, true);
  for (const bad of [undefined, {}, { required: true }, { required: true, waiting: wait }]) assert.equal(parseSecondPerson(bad), undefined);
});

test('closing a request reports only what the API confirmed', async () => {
  const form = { approvalId: id, reference: 'ticket:1' }, path = '/admin/approvals/action';
  const send = (fields: Record<string, string>, reply: object, status = 200, from = origin) => handleApprovalClose(post(fields, path, from), origin, { getAccess, api: api(reply, status) });
  const done = { contract: operatorApprovalsContract, id, status: 'declined' };
  assert.equal(notice(await send(form, done)), 'declined');
  assert.equal(notice(await send(form, { ...done, status: 'withdrawn' })), 'withdrawn');
  assert.equal(notice(await send(form, { ...done, status: 'approved' })), 'unavailable');
  assert.equal(notice(await send(form, { error: 'approval_closed' }, 409)), 'approval_closed');
  assert.equal(notice(await send({ ...form, reference: 'free text' }, done)), 'invalid_approval_change');
  assert.equal((await send(form, done, 200, 'https://evil.example')).status, 403);
  assert.equal((await send({ ...form, extra: '1' }, done)).status, 400);
  assert.equal((await send(form, { error: 'operator_not_authorized' }, 403)).status, 403);
  assert.ok(approvalNotices.withdrawn);
});

test('a change that waits for a second operator is never reported as done', async () => {
  const fields = { intent: 'change-role', personId: person, operation: 'grant', role: 'platform_admin', lastDay: '', expectedState: 'a'.repeat(64), reference: 'ticket:1' };
  const reply = { contract: 'accesslobby.admin.v0.1', personId: person, role: 'platform_admin', effect: 'waiting', changed: false, waiting: wait };
  const response = await handleRoleChange(post(fields, '/admin/operators/action'), origin, { getAccess, api: api(reply) } as never);
  assert.equal(notice(response), 'waiting');
  const request = { id, status: 'requested', requestedAt: wait.requestedAt, dueAt: '2027-01-21T10:00:00.000Z', closedAt: null, personId: person };
  const decide = (body: object) => handleDeletionDecision(post({ requestId: id, decision: 'completed', reference: 'ticket:1' }, '/admin/deletion-requests/action'), origin, { getAccess, api: api(body) } as never);
  assert.equal(notice(await decide({ contract: adminDeletionRequestsContract, changed: false, request, waiting: wait })), 'waiting');
  assert.equal(notice(await decide({ contract: adminDeletionRequestsContract, changed: false, request })), 'unavailable');
});
