import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { RecoveryAlert } from '../components/recovery-alert';
import { accountRecoveryContract, handleRecoveryKeyAction, handleRecoveryRequestAction, parseAccountRecovery, parseRecoveryAnswer, parseRecoveryView,
  publicRecoveryContract, recoveryCookie } from '../lib/account-recovery';
import { adminRecoveryRequestsContract, handleRecoveryDecision, parseAdminRecoveryRequests } from '../lib/admin-recovery-requests';
import { parseCurrentPersonResponse } from '../lib/current-identity-model';

const origin = 'https://accesslobby.example.test';
const personId = 'c76d5f6b-f8f6-413b-b06b-19bfc95ff187', requestId = '18b72d01-8ac8-4afe-b75b-779c2ec09745';
const at = '2026-12-22T10:00:00.000Z', later = '2026-12-29T10:00:00.000Z';
const sampleKey = Array(8).fill('0000').join('-');
const policy = { approvals: 2, waitDays: 7 };
const requested = { id: requestId, status: 'requested', requestedAt: at, expiresAt: later, waitEndsAt: null, closedAt: null };
const state = { contract: accountRecoveryContract, policy, recentSignIn: true, key: { createdAt: at }, request: null };
const post = (fields: Record<string, string>, from: string | null = origin) => new Request(`${origin}/action`, { method: 'POST',
  headers: { ...(from ? { origin: from } : {}), 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields) });
const notice = (response: Response) => new URL(response.headers.get('location')!, origin).searchParams.get('notice');
type Sent = { path: string; body: object };
function harness(reply: object, status = 200) {
  const sent: Sent[] = [], sealed: Record<string, unknown>[] = [];
  const seal = async (value: Record<string, unknown>) => { sealed.push(value); return 'sealed-value'; };
  return { sent, sealed, key: { getIdentity: async () => ({ state: 'ready', person: { id: personId, status: 'active' } }) as const, seal, secure: true,
      api: async (path: string, init: { method: string; body: object }) => { sent.push({ path, body: init.body }); return Response.json(reply, { status }); } },
    open: { seal, secure: true, api: async (path: string, body: object) => { sent.push({ path, body }); return Response.json(reply, { status }); } } };
}

test('recovery parsers accept only consistent states', () => {
  assert.equal(parseAccountRecovery(state)?.recentSignIn, true);
  assert.equal(parseAccountRecovery({ ...state, contract: 'other' }), null);
  assert.equal(parseAccountRecovery({ ...state, key: {} }), null);
  assert.equal(parseAccountRecovery({ ...state, request: { ...requested, closedAt: at } }), null, 'An open request has no closing time');
  assert.equal(parseAccountRecovery({ ...state, request: { ...requested, status: 'waiting' } }), null, 'A waiting request says when the wait ends');
  assert.equal(parseRecoveryAnswer({ contract: publicRecoveryContract, policy, request: null }), null);
  assert.deepEqual(parseRecoveryView({ kind: 'key', personId, recoveryKey: sampleKey, exp: 1 }), { kind: 'key', personId, recoveryKey: sampleKey });
  assert.equal(parseRecoveryView({ kind: 'key', personId, recoveryKey: 'short' }), null);
  assert.equal(parseRecoveryView({ accessToken: 'token' }), null, 'A session envelope is never a recovery view');
});

test('a new key reaches only the sealed HttpOnly cookie, never the address, and a click from another site is refused', async () => {
  const run = harness({ ...state, recoveryKey: sampleKey });
  assert.equal((await handleRecoveryKeyAction(post({ intent: 'create-key' }, 'https://evil.example'), origin, run.key)).status, 403);
  assert.equal((await handleRecoveryKeyAction(post({ intent: 'create-key' }, null), origin, run.key)).status, 403);
  assert.equal(run.sent.length, 0);
  const made = await handleRecoveryKeyAction(post({ intent: 'create-key' }), origin, run.key);
  assert.equal(notice(made), 'key_created');
  assert.deepEqual(run.sent, [{ path: '/v1/account/recovery/key', body: {} }]);
  assert.deepEqual(run.sealed, [{ kind: 'key', personId, recoveryKey: sampleKey }]);
  assert.match(made.headers.get('set-cookie')!, /^__Host-al-recovery=sealed-value; Path=\/; HttpOnly; SameSite=Lax; Max-Age=600; Secure$/);
  assert.match(made.headers.get('cache-control')!, /no-store/);
  assert.doesNotMatch(JSON.stringify([...made.headers]), new RegExp(sampleKey));
  const saved = await handleRecoveryKeyAction(post({ intent: 'key-saved' }), origin, run.key);
  assert.equal(notice(saved), 'key_saved'); assert.match(saved.headers.get('set-cookie')!, /=; .*Max-Age=0/); assert.equal(run.sent.length, 1);
  assert.equal(recoveryCookie(false), 'al-recovery');
});

test('key actions report refusals and unclear replies truthfully', async () => {
  const stale = harness({ error: 'recent_sign_in_required' }, 403);
  assert.equal(notice(await handleRecoveryKeyAction(post({ intent: 'create-key' }), origin, stale.key)), 'recent_sign_in_required');
  const odd = harness({ ...state });
  assert.equal(notice(await handleRecoveryKeyAction(post({ intent: 'create-key' }), origin, odd.key)), 'unavailable', 'No key in the reply is not a new key');
  assert.equal(notice(await handleRecoveryKeyAction(post({ intent: 'remove-key' }), origin, odd.key)), 'confirm_required');
  assert.equal(odd.sent.length, 1);
  assert.equal(notice(await handleRecoveryKeyAction(post({ intent: 'remove-key', confirm: 'yes' }), origin, odd.key)), 'unavailable', 'A key that is still there was not removed');
  const removed = harness({ ...state, key: null });
  assert.equal(notice(await handleRecoveryKeyAction(post({ intent: 'remove-key', confirm: 'yes' }), origin, removed.key)), 'key_removed');
  const stopped = harness({ ...state, key: null, request: { ...requested, status: 'cancelled', closedAt: later } });
  assert.equal(notice(await handleRecoveryKeyAction(post({ intent: 'cancel-request', requestId }), origin, stopped.key)), 'request_cancelled');
  assert.deepEqual(stopped.sent, [{ path: '/v1/account/recovery/cancel', body: { requestId } }]);
  const still = harness({ ...state, request: requested });
  assert.equal(notice(await handleRecoveryKeyAction(post({ intent: 'cancel-request', requestId }), origin, still.key)), 'unavailable');
  for (const fields of Array<Record<string, string>>({ intent: 'other' }, { intent: 'constructor' }, { intent: 'cancel-request', requestId: 'x' }, { intent: 'create-key', extra: '1' })) {
    assert.equal((await handleRecoveryKeyAction(post(fields), origin, still.key)).status, 400);
  }
  const signedOut = await handleRecoveryKeyAction(post({ intent: 'create-key' }), origin, { ...still.key, getIdentity: async () => ({ state: 'signed-out' }) });
  assert.match(signedOut.headers.get('location')!, /\/auth\/login\?returnTo=%2Fsecurity%2Frecovery-key$/);
});

test('a signed-out request sends the key in the body only and keeps the answer sealed', async () => {
  const run = harness({ contract: publicRecoveryContract, policy, request: requested, changed: true, requestId: 'opaque' });
  const form = { intent: 'request', recoveryKey: ` ${sampleKey} `, newEmail: 'new@example.test' };
  assert.equal((await handleRecoveryRequestAction(post(form, 'https://evil.example'), origin, run.open)).status, 403);
  const sent = await handleRecoveryRequestAction(post(form), origin, run.open);
  assert.equal(sent.headers.get('location'), `${origin}/recovery/request`);
  assert.deepEqual(run.sent, [{ path: '/v1/public/account-recovery', body: { recoveryKey: sampleKey, newEmail: 'new@example.test' } }]);
  assert.deepEqual(run.sealed, [{ kind: 'request', policy, request: requested }]);
  await handleRecoveryRequestAction(post({ intent: 'status', recoveryKey: sampleKey }), origin, run.open);
  assert.equal(run.sent[1]!.path, '/v1/public/account-recovery/status');
  assert.match((await handleRecoveryRequestAction(post({ intent: 'done' }), origin, run.open)).headers.get('set-cookie')!, /Max-Age=0/);
  assert.equal((await handleRecoveryRequestAction(post({ intent: 'status', recoveryKey: sampleKey, newEmail: 'a@b.test' }), origin, run.open)).status, 400);
  assert.equal((await handleRecoveryRequestAction(post({ ...form, newEmail: 'a'.repeat(3000) }), origin, run.open)).status, 400);
  for (const [reply, status, expected] of [[{ error: 'recovery_key_not_accepted' }, 401, 'recovery_key_not_accepted'], [{}, 429, 'busy'],
    [{ error: 'something_new' }, 500, 'unavailable'], [{ contract: 'other' }, 200, 'unavailable']] as const) {
    assert.equal(notice(await handleRecoveryRequestAction(post(form), origin, harness(reply, status).open)), expected);
  }
});

const access = (managePeople: boolean) => ({ state: 'ready' as const, access: { contract: 'accesslobby.operator.v0.1', roles: [],
  capabilities: { read: true, reviewApplications: false, managePeople, activateApplications: false, manageRoles: false, manageGovernanceRoles: false, manageRegistration: false } } as never });

test('only an identity operator acts on a request; the typed address goes with an approval and nothing else', async () => {
  const run = harness({ contract: adminRecoveryRequestsContract, policy, request: { ...requested, status: 'waiting', waitEndsAt: later }, action: 'approve', changed: true });
  const allowed = { getAccess: async () => access(true), api: run.key.api };
  const form = { requestId, action: 'approve', reference: 'ticket:rec-1', newEmail: 'new@example.test' };
  assert.equal((await handleRecoveryDecision(post(form), origin, { ...allowed, getAccess: async () => access(false) })).status, 403);
  assert.equal((await handleRecoveryDecision(post(form, 'https://evil.example'), origin, allowed)).status, 403);
  assert.equal((await handleRecoveryDecision(post({ ...form, action: 'decline' }), origin, allowed)).status, 400, 'An address is accepted only with an approval');
  assert.equal((await handleRecoveryDecision(post({ requestId, action: 'take-over', reference: 'ticket:1' }), origin, allowed)).status, 400);
  assert.equal(notice(await handleRecoveryDecision(post({ ...form, reference: 'free text' }), origin, allowed)), 'invalid_recovery_decision');
  assert.equal(run.sent.length, 0);
  assert.equal(notice(await handleRecoveryDecision(post(form), origin, allowed)), 'approve');
  assert.deepEqual(run.sent, [{ path: `/v1/admin/recovery-requests/${requestId}/decision`, body: { action: 'approve', reference: 'ticket:rec-1', newEmail: 'new@example.test' } }]);
  assert.equal(notice(await handleRecoveryDecision(post({ requestId, action: 'complete', reference: 'ticket:rec-1' }), origin, allowed)), 'unavailable', 'A reply about another action confirms nothing');
  for (const code of ['recovery_email_mismatch', 'recovery_second_operator_required', 'recovery_wait_not_over']) {
    assert.equal(notice(await handleRecoveryDecision(post(form), origin, { ...allowed, api: harness({ error: code }, 409).key.api })), code);
  }
  assert.match((await handleRecoveryDecision(post(form), origin, { ...allowed, api: harness({ error: 'operator_step_up_required' }, 403).key.api })).headers.get('location')!, /^\/admin\/recovery-requests$/);
});

test('the operator list parser refuses malformed approvals', () => {
  const item = { ...requested, personId, personStatus: 'active', protectedOperator: false, signInIds: ['sign-in-1'], keySavedAt: at, notifiedAt: null,
    approvals: [{ by: personId, at, reference: 'ticket:1' }], approvedByYou: false, closedBy: null, reference: null };
  const list = { contract: adminRecoveryRequestsContract, status: 'open', canManage: true, policy, requests: [item], nextCursor: null };
  assert.equal(parseAdminRecoveryRequests(list)?.requests[0]?.approvals.length, 1);
  assert.equal(parseAdminRecoveryRequests({ ...list, requests: [{ ...item, approvals: [{ by: 'x' }] }] }), null);
  assert.equal(parseAdminRecoveryRequests({ ...list, policy: { approvals: 0, waitDays: 7 } }), null);
});

test('signed-in pages warn only while a recovery request is open', () => {
  const me = (extra: object) => parseCurrentPersonResponse({ contract: 'accesslobby.identity.v0.1', person: { id: personId, status: 'active' }, ...extra });
  const flagged = me({ accountRecoveryOpen: true }) ?? me({ person: { id: personId, status: 'active', accountRecoveryOpen: true } });
  assert.equal(flagged?.accountRecoveryOpen, true);
  assert.match(renderToStaticMarkup(createElement(RecoveryAlert, { person: flagged! })), /role="alert".*\/security\/recovery-key/);
  assert.equal(renderToStaticMarkup(createElement(RecoveryAlert, { person: me({})! })), '');
});
