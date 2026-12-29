import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { GET as login } from '../app/auth/login/route';
import { OwnerRequestAlert } from '../components/owner-request-alert';
import { adminOwnerRequestsContract, handleOwnerDecision, parseAdminOwnerRequests } from '../lib/admin-owner-requests';
import { accountLoginReturn, operatorLoginReturn, ownerRequestReturn } from '../lib/auth-return';
import { parseCurrentPersonResponse } from '../lib/current-identity-model';
import { memberChangeHref } from '../lib/member-changes';
import { authorizationUrl } from '../lib/oidc';
import { handleLeavingAction, leavingContract } from '../lib/organization-leaving';
import { handleOwnerRequestAction, ownerRequestContract, parseOwnerRequestState } from '../lib/owner-requests';

const origin = 'https://accesslobby.example.test';
const org = '22222222-2222-4222-8222-222222222222', person = '44444444-4444-4444-8444-444444444444', other = '55555555-5555-4555-8555-555555555555', requestId = '18b72d01-8ac8-4afe-b75b-779c2ec09745';
const at = '2026-12-22T10:00:00.000Z', later = '2027-01-21T10:00:00.000Z';
const policy = { administratorDays: 30, proofDays: 30, waitDays: 30, approvals: 2, undoDays: 30 };
const facts = { id: requestId, status: 'proof', proof: { kind: 'contact', target: 'billing' }, askedBy: person, requestedAt: at, expiresAt: later, codeSentAt: null, provenAt: null,
  notifiedAt: null, waitEndsAt: null, completedAt: null, undoUntil: null, closedAt: null };
const request = { ...facts, askedByYou: true, attemptsLeft: 5, dns: null, actions: ['enter_code', 'withdraw'] };
const state = { contract: ownerRequestContract, organizationId: org, viewerRole: 'administrator', policy, twoStepConfirmed: true, canAskFrom: at, proofs: null, request };
const post = (fields: Record<string, string>, from: string | null = origin) => new Request(`${origin}/action`, { method: 'POST',
  headers: { ...(from ? { origin: from } : {}), 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields) });
const notice = (response: Response) => new URL(response.headers.get('location')!, origin).searchParams.get('notice');
function harness(reply: object, status = 200) {
  const sent: { path: string; body: object }[] = [];
  return { sent, getIdentity: async () => ({ state: 'ready', person: { id: person, status: 'active' } }) as const,
    api: async (path: string, init: { method: string; body: object }) => { sent.push({ path, body: init.body }); return Response.json(reply, { status }); } };
}

test('OWN-003: a state is shown only when it is complete and its dates fit', () => {
  assert.equal(parseOwnerRequestState(state, org)?.request?.actions.length, 2);
  for (const bad of [{ ...state, contract: 'x' }, { ...state, organizationId: other }, { ...state, viewerRole: 'member' }, { ...state, policy: { ...policy, waitDays: 0 } },
    { ...state, request: { ...request, status: 'waiting' } }, { ...state, request: { ...request, closedAt: at } }, { ...state, request: { ...request, status: 'completed', closedAt: at } },
    { ...state, request: { ...request, actions: ['approve'] } }, { ...state, request: { ...request, proof: { kind: 'contact', target: 'someone@example.test' } } },
    { ...state, proofs: { websites: [{ applicationId: 'x', name: 'Shop', host: 'shop.example' }], contacts: [] } }]) assert.equal(parseOwnerRequestState(bad, org), null);
});

test('OWN-003: asking and proving send exactly what was chosen and never claim more than the reply says', async () => {
  const act = (fields: Record<string, string>, run: ReturnType<typeof harness>, from: string | null = origin) => handleOwnerRequestAction(post(fields, from), origin, org, run);
  const run = harness(state);
  assert.equal((await act({ intent: 'ask', proof: 'contact:billing' }, run, 'https://evil.example')).status, 403);
  assert.equal((await act({ intent: 'ask', proof: 'contact:friend' }, run)).status, 400);
  assert.equal((await act({ intent: 'ask', proof: 'website:shop' }, run)).status, 400);
  assert.equal((await act({ intent: 'approve', requestId }, run)).status, 400);
  assert.equal(notice(await act({ intent: 'ask' }, run)), 'proof_required');
  assert.equal(notice(await act({ intent: 'enter_code', requestId, code: ' ' }, run)), 'code_required');
  assert.equal(run.sent.length, 0);
  assert.equal(notice(await act({ intent: 'ask', proof: 'contact:billing' }, run)), 'asked');
  await act({ intent: 'ask', proof: `website:${other}` }, run);
  assert.deepEqual(run.sent, [{ path: `/v1/organizations/${org}/owner-request`, body: { contact: 'billing' } }, { path: `/v1/organizations/${org}/owner-request`, body: { website: other } }]);
  const code = { intent: 'enter_code', requestId, code: 'ABCDE-12345' };
  const wrong = harness({ ...state, action: 'enter_code', accepted: false });
  assert.equal(notice(await act(code, wrong)), 'code_wrong');
  assert.deepEqual(wrong.sent[0], { path: `/v1/organizations/${org}/owner-request/actions`, body: { action: 'enter_code', requestId, code: 'ABCDE-12345' } });
  assert.equal(notice(await act(code, harness({ ...state, request: { ...request, status: 'code_refused', closedAt: at, actions: [] }, action: 'enter_code', accepted: false }))), 'code_refused');
  assert.equal(notice(await act(code, harness({ ...state, action: 'enter_code', accepted: true }))), 'unavailable', 'Still unproven is not proven');
  assert.equal(notice(await act(code, harness({ ...state, request: { ...request, status: 'proven', provenAt: at, actions: ['withdraw'] }, action: 'enter_code', accepted: true }))), 'proven');
  assert.equal(notice(await act({ intent: 'object', requestId }, harness({ ...state, action: 'object', accepted: true }))), 'unavailable', 'Still open is not stopped');
  assert.equal(notice(await act({ intent: 'ask', proof: 'contact:billing' }, harness({ error: 'second_step_required' }, 403))), 'second_step_required');
  assert.equal((await act({ intent: 'ask', proof: 'contact:billing' }, harness({ error: 'membership_permission_denied' }, 403))).status, 403);
  const out = await handleOwnerRequestAction(post({ intent: 'withdraw', requestId }), origin, org, { ...run, getIdentity: async () => ({ state: 'signed-out' }) });
  assert.match(out.headers.get('location')!, /notice=action_not_saved/);
});

test('OWN-003: confirming asks for the second step and returns to this page only', async () => {
  const page = `/organizations/${org}/new-owner`;
  assert.equal(accountLoginReturn(page), page);
  assert.equal(ownerRequestReturn(page), page);
  for (const path of ['/account', `/organizations/${org}`, `${page}?x=1`, `https://evil.example${page}`, `${page}/action`, null]) assert.equal(ownerRequestReturn(path), null);
  assert.equal(operatorLoginReturn('/admin/owner-requests'), '/admin/owner-requests');
  process.env.OIDC_CLIENT_ID ??= 'accesslobby-web'; process.env.WEB_BASE_URL ??= origin;
  const url = (intent: 'confirm' | null) => authorizationUrl({ authorization_endpoint: 'https://sign-in.example.test/auth' }, { state: 's', nonce: 'n', codeChallenge: 'c' }, intent);
  assert.equal(url('confirm').searchParams.get('acr_values'), '2');
  assert.equal(url(null).searchParams.get('acr_values'), null);
  // The route itself: a refused address never reaches the sign-in service, which does not answer in this test.
  process.env.OIDC_ISSUER = 'http://127.0.0.1:9';
  const start = async (returnTo: string | null) => new URL((await login(new Request(`${origin}/auth/login?${new URLSearchParams({ intent: 'confirm', ...(returnTo ? { returnTo } : {}) })}`)))
    .headers.get('location')!).searchParams.get('error');
  assert.equal(await start(page), 'issuer_unavailable');
  for (const path of [null, '/account', '/admin', `https://evil.example${page}`]) assert.equal(await start(path), 'login_failed');
});

test('OWN-003: operators decide one step at a time, and a reply about something else confirms nothing', async () => {
  const access = (managePeople: boolean) => async () => ({ state: 'ready' as const, access: { capabilities: { managePeople } } as never });
  const reply = (status: string, action: string, changed = true) => ({ contract: adminOwnerRequestsContract, action, changed,
    request: { ...facts, status, waitEndsAt: at, ...(status === 'completed' ? { closedAt: at, undoUntil: later } : {}) } });
  const form = { requestId, action: 'approve', reference: 'ticket:own-1' };
  const run = harness(reply('waiting', 'approve')), allowed = { getAccess: access(true), api: run.api };
  assert.equal((await handleOwnerDecision(post(form), origin, { ...allowed, getAccess: access(false) })).status, 403);
  assert.equal((await handleOwnerDecision(post({ ...form, extra: '1' }), origin, allowed)).status, 400);
  assert.equal(notice(await handleOwnerDecision(post({ ...form, reference: 'free text' }), origin, allowed)), 'invalid_owner_decision');
  assert.equal(run.sent.length, 0);
  assert.equal(notice(await handleOwnerDecision(post(form), origin, allowed)), 'approve');
  assert.deepEqual(run.sent, [{ path: `/v1/admin/owner-requests/${requestId}/decision`, body: { action: 'approve', reference: 'ticket:own-1' } }]);
  assert.equal(notice(await handleOwnerDecision(post(form), origin, { ...allowed, api: harness(reply('completed', 'approve')).api })), 'completed');
  assert.equal(notice(await handleOwnerDecision(post({ ...form, action: 'notice_sent' }), origin, allowed)), 'unavailable');
  assert.equal(notice(await handleOwnerDecision(post(form), origin, { ...allowed, api: harness({ error: 'owner_wait_not_over' }, 409).api })), 'owner_wait_not_over');
  assert.match((await handleOwnerDecision(post(form), origin, { ...allowed, api: harness({ error: 'operator_step_up_required' }, 403).api })).headers.get('location')!, /^\/admin\/owner-requests$/);
  const item = { ...facts, organizationId: org, organizationName: 'Kofi Trading', organizationStatus: 'active', people: 4, askerStatus: 'active', administratorSince: at, website: null,
    contact: { email: 'accounts@kofi.example', code: 'ABCDE-12345' }, owners: [{ personId: other, status: 'active', signInIds: ['sign-in-1'] }], approvals: [], approvedByYou: false, ownCompany: false,
    closedBy: null, reference: null };
  const list = { contract: adminOwnerRequestsContract, status: 'open', canManage: true, policy, requests: [item], nextCursor: null };
  assert.equal(parseAdminOwnerRequests(list)?.requests[0]?.owners[0]?.signInIds[0], 'sign-in-1');
  for (const bad of [{ owners: [{ personId: 'x' }] }, { ownCompany: undefined }, { contact: { email: 'a@b.test' } }, { organizationStatus: 'gone' }]) assert.equal(parseAdminOwnerRequests({ ...list, requests: [{ ...item, ...bad }] }), null);
});

test('OWN-003: an owner who comes back and the other administrators are told on their pages', () => {
  const me = (ownerRequest: unknown) => parseCurrentPersonResponse({ person: { id: person, status: 'active' }, ownerRequest })!;
  const show = (value: unknown, organizationId?: string) => renderToStaticMarkup(createElement(OwnerRequestAlert, { person: me(value), organizationId }));
  const about = (state: string) => ({ organizationId: org, organizationName: 'Kofi Trading', state });
  assert.match(show(about('asked')), /role="alert".*Kofi Trading.*stop the request/s);
  assert.match(show(about('ended')), /role="status".*still an owner/s);
  assert.match(show(about('new_owner'), org), new RegExp(`undo this.*/organizations/${org}/new-owner`, 's'));
  assert.equal(show(about('new_owner'), other), '');
  for (const bad of [undefined, about('other'), { ...about('asked'), organizationId: '../admin' }]) assert.equal(show(bad), '');
});

test('OWN-004: saying that you leave goes back to the leaving page and claims only what was saved', async () => {
  const act = (fields: Record<string, string>, run: ReturnType<typeof harness>) => handleLeavingAction(post(fields), origin, org, run);
  const run = harness({ contract: leavingContract, organizationId: org, changed: true, leavesFrom: later });
  const said = await act({ announce: 'yes' }, run);
  assert.equal(said.headers.get('location'), `${origin}${memberChangeHref(org, { change: 'remove', people: [person] })}&notice=announced`);
  assert.deepEqual(run.sent, [{ path: `/v1/organizations/${org}/leaving`, body: { announce: true } }]);
  assert.equal(notice(await act({ announce: 'no' }, run)), 'unavailable');
  assert.equal(notice(await act({ announce: 'no' }, harness({ contract: leavingContract, organizationId: org, changed: true, leavesFrom: null }))), 'stays');
  assert.equal(notice(await act({ announce: 'yes' }, harness({ error: 'owner_names_replacement' }, 409))), 'owner_names_replacement');
  assert.equal((await act({ announce: 'maybe' }, run)).status, 400);
});
