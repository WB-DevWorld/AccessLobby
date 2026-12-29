import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MergeAlert } from '../components/recovery-alert';
import { accountMergeContract, accountMergeEnabled, handleAccountMergeAction, handleClosedAccountUndo, parseAccountMerge, parseMergeView, readClosedMerge, type MergeView } from '../lib/account-merge';
import { accountLoginDestination, accountLoginReturn } from '../lib/auth-return';
import { parseCurrentPersonResponse } from '../lib/current-identity-model';
import { handleOrganizationMergeAction, loadOrganizationMerges, organizationMergesContract, parseOrganizationMerges } from '../lib/organization-account-merges';

const origin = 'https://accesslobby.example.test';
const personId = 'c76d5f6b-f8f6-413b-b06b-19bfc95ff187', otherId = '5f0e3c1a-2b4d-4e6f-8a9b-0c1d2e3f4a5b', mergeId = '18b72d01-8ac8-4afe-b75b-779c2ec09745', org = '7f9c24e5-1a2b-4c3d-8e4f-5a6b7c8d9e0f';
const at = '2026-12-28T10:00:00.000Z', later = '2027-01-04T10:00:00.000Z';
const code = 'A'.repeat(43);
const overview = { apps: [{ clientId: 'notes', name: 'Notes', lastUsedAt: at }], organizations: [{ id: org, name: 'Acme', role: 'owner', keptRole: 'member', higherRole: 'needs_owner' }], ownedApps: [], runningServices: [] };
const base = { id: mergeId, closing: null, startedHere: true, otherEmail: null, proofEndsAt: at, confirmedAt: null, waitEndsAt: null, mergedAt: null, undoUntil: null, endedAt: null, endReason: null };
const proving = { ...base, status: 'proving' }, joined = { ...base, status: 'joined', otherEmail: 'a•••@example.test', closeThis: overview, closeOther: overview };
const waiting = { ...base, status: 'waiting', closing: 'other', waitEndsAt: later, moving: overview }, merged = { ...base, status: 'merged', closing: 'other', waitEndsAt: at, undoUntil: later };
const stopped = { ...base, status: 'stopped', endedAt: at, endReason: 'account_stopped' };
const state = (merge: object | null) => ({ contract: accountMergeContract, available: true, recentSignIn: true, policy: { objectDays: 7, undoDays: 30, sittingMinutes: 30 }, merge });
const post = (fields: Record<string, string> | [string, string][], from: string | null = origin) => new Request(`${origin}/action`, { method: 'POST',
  headers: { ...(from ? { origin: from } : {}), 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields) });
const notice = (response: Response) => new URL(response.headers.get('location')!, origin).searchParams.get('notice');
function harness(reply: object, status = 200, { view = null as MergeView | null, company = false as boolean | null } = {}) {
  const sent: { path: string; body: object }[] = [], sealed: Record<string, unknown>[] = [];
  return { sent, sealed, use: { getIdentity: async () => ({ state: 'ready', person: { id: personId, status: 'active' } }) as const, secure: true, readView: async () => view, companySignIn: async () => company,
    seal: async (value: Record<string, unknown>) => { sealed.push(value); return 'sealed-value'; },
    api: async (path: string, init: { method: string; body: object }) => { sent.push({ path, body: init.body }); return Response.json(reply, { status }); } } };
}

test('the parser accepts every state of a merge and refuses inconsistent ones', () => {
  for (const merge of [null, proving, joined, waiting, merged, stopped, { ...merged, status: 'finished', endedAt: later }, { ...merged, status: 'undone', endedAt: later }]) assert.ok(parseAccountMerge(state(merge)), JSON.stringify(merge));
  for (const merge of [{ ...waiting, closing: null }, { ...waiting, moving: undefined }, { ...merged, undoUntil: null }, { ...stopped, endReason: null }, { ...joined, closeThis: {} }, { ...proving, status: 'other' }]) assert.equal(parseAccountMerge(state(merge)), null);
  assert.equal(parseAccountMerge({ ...state(null), contract: 'other' }), null);
  assert.equal(parseMergeView({ accessToken: 'token' }), null, 'A session envelope is never a merge view');
  assert.deepEqual(parseMergeView({ kind: 'code', personId, code, exp: 1 }), { kind: 'code', personId, code });
});

test('the code goes only into the sealed HttpOnly cookie, and another site cannot start anything', async () => {
  const run = harness({ ...state(proving), code });
  assert.equal((await handleAccountMergeAction(post({ intent: 'start' }, 'https://evil.example'), origin, run.use)).status, 403);
  assert.equal((await handleAccountMergeAction(post({ intent: 'start' }, null), origin, run.use)).status, 403);
  assert.equal(run.sent.length, 0);
  const made = await handleAccountMergeAction(post({ intent: 'start' }), origin, run.use);
  assert.equal(made.headers.get('location'), `${origin}/accounts/merge`);
  assert.deepEqual(run.sent, [{ path: '/v1/account/merge/start', body: { companySignIn: false } }]);
  assert.deepEqual(run.sealed, [{ kind: 'code', personId, code }]);
  assert.match(made.headers.get('set-cookie')!, /^__Host-al-merge=sealed-value; Path=\/; HttpOnly; SameSite=Lax; Max-Age=1800; Secure$/);
  assert.doesNotMatch(JSON.stringify([...made.headers]), new RegExp(code));
});

test('a company sign-in that could not be read is never sent on as "no"', async () => {
  const unknown = harness({ ...state(proving), code }, 200, { company: null });
  assert.equal(notice(await handleAccountMergeAction(post({ intent: 'start' }), origin, unknown.use)), 'company_sign_in_unknown');
  assert.equal(unknown.sent.length, 0);
  const connected = harness({ error: 'company_sign_in' }, 409, { company: true });
  assert.equal(notice(await handleAccountMergeAction(post({ intent: 'start' }), origin, connected.use)), 'company_sign_in');
  assert.deepEqual(connected.sent[0]!.body, { companySignIn: true });
});

test('the second account joins with the code of the first, and never the same account twice', async () => {
  const none = harness(state(joined));
  assert.equal(notice(await handleAccountMergeAction(post({ intent: 'join' }), origin, none.use)), 'account_merge_proof_expired');
  const same = harness(state(joined), 200, { view: { kind: 'code', personId, code } });
  assert.equal(notice(await handleAccountMergeAction(post({ intent: 'join' }), origin, same.use)), 'same_account');
  assert.equal(none.sent.length + same.sent.length, 0);
  const good = harness(state(joined), 200, { view: { kind: 'code', personId: otherId, code } });
  const done = await handleAccountMergeAction(post({ intent: 'join' }), origin, good.use);
  assert.equal(notice(done), 'joined'); assert.match(done.headers.get('set-cookie')!, /Max-Age=0/);
  assert.deepEqual(good.sent, [{ path: '/v1/account/merge/join', body: { code, companySignIn: false } }]);
});

test('confirming names every ticked app, and outcomes are reported truthfully', async () => {
  const good = harness(state(waiting));
  assert.equal(notice(await handleAccountMergeAction(post([['intent', 'confirm'], ['mergeId', mergeId], ['close', 'other'], ['app', 'notes'], ['app', 'shop']]), origin, good.use)), 'confirmed');
  assert.deepEqual(good.sent, [{ path: '/v1/account/merge/confirm', body: { mergeId, close: 'other', acceptedApps: ['notes', 'shop'] } }]);
  const missing = await handleAccountMergeAction(post({ intent: 'confirm', mergeId, close: 'this' }), origin, harness({ error: 'apps_not_accepted' }, 409).use);
  assert.equal(notice(missing), 'apps_not_accepted'); assert.match(missing.headers.get('location')!, /close=this/);
  assert.equal(notice(await handleAccountMergeAction(post({ intent: 'stop', mergeId }), origin, harness(state(stopped)).use)), 'stopped');
  assert.equal(notice(await handleAccountMergeAction(post({ intent: 'stop', mergeId }), origin, harness(state(null)).use)), 'stopped');
  assert.equal(notice(await handleAccountMergeAction(post({ intent: 'stop', mergeId }), origin, harness(state(waiting)).use)), 'unavailable', 'A merge that still waits was not stopped');
  const undone = { ...merged, status: 'undone', endedAt: later };
  assert.equal(notice(await handleAccountMergeAction(post({ intent: 'undo', mergeId }), origin, harness({ ...state(undone), notReturned: 0 }).use)), 'undone');
  assert.equal(notice(await handleAccountMergeAction(post({ intent: 'undo', mergeId }), origin, harness({ ...state(undone), notReturned: 2 }).use)), 'undone_partly');
  for (const fields of Array<Record<string, string>>({ intent: 'other' }, { intent: 'stop' }, { intent: 'start', extra: '1' }, { intent: 'confirm', mergeId, close: 'both' }, { intent: 'confirm', mergeId, close: 'this', app: 'No Such' })) {
    assert.equal((await handleAccountMergeAction(post(fields), origin, good.use)).status, 400);
  }
  assert.equal(good.sent.length, 1);
});

test('a closed account can only undo, with its own sealed token', async () => {
  const closed = { id: mergeId, mergedAt: at, undoUntil: later, otherEmail: 'b•••@example.test' };
  const found = await readClosedMerge('token', 'http://api', (async () => Response.json({ contract: accountMergeContract, merge: closed })) as typeof fetch);
  assert.deepEqual(found, { mergeId, mergedAt: at, undoUntil: later, otherEmail: 'b•••@example.test' });
  assert.equal(await readClosedMerge('token', 'http://api', (async () => Response.json({ error: 'identity_suspended' }, { status: 403 })) as typeof fetch), null, 'An ordinary suspension opens nothing');
  const view = parseMergeView({ kind: 'closed', accessToken: 'token', ...found });
  assert.equal(view?.kind, 'closed');
  const sent: unknown[] = [], use = (reply: object, status = 200, seen: MergeView | null = view) => ({ secure: true, readView: async () => seen,
    api: async (token: string, body: object) => { sent.push([token, body]); return Response.json(reply, { status }); } });
  assert.equal((await handleClosedAccountUndo(post({ intent: 'undo' }, 'https://evil.example'), origin, use({}))).status, 403);
  assert.equal(notice(await handleClosedAccountUndo(post({ intent: 'undo' }), origin, use({}, 200, null))), 'expired');
  assert.equal(sent.length, 0);
  const done = await handleClosedAccountUndo(post({ intent: 'undo' }), origin, use({ contract: accountMergeContract, undone: true, notReturned: 0 }));
  assert.equal(notice(done), 'undone'); assert.match(done.headers.get('set-cookie')!, /Max-Age=0/);
  assert.deepEqual(sent, [['token', { mergeId }]]);
  assert.equal(notice(await handleClosedAccountUndo(post({ intent: 'undo' }), origin, use({}))), 'unavailable');
});

test('owners stop a merge or agree to a role, and an unreadable list is not an empty one', async () => {
  const item = { id: mergeId, closingPersonId: personId, stayingPersonId: otherId, endsAt: later, role: 'owner', stayingRole: 'member', higherRole: 'needs_owner' };
  const answer = (merges: object[]) => ({ contract: organizationMergesContract, organizationId: org, merges });
  assert.equal(parseOrganizationMerges(answer([item]), org)?.length, 1);
  assert.equal(parseOrganizationMerges(answer([item]), otherId), null);
  assert.equal(await loadOrganizationMerges(org, async () => Response.json({}, { status: 503 })), null);
  const run = async (fields: Record<string, string>, reply: object, status = 200) => handleOrganizationMergeAction(post(fields), origin, org, { hasSession: async () => true, api: async () => Response.json(reply, { status }) });
  const said = async (response: Promise<Response>) => new URL((await response).headers.get('location')!).searchParams.get('accountMerge');
  assert.equal(await said(run({ action: 'stop', mergeId }, answer([]))), 'stopped');
  assert.equal(await said(run({ action: 'stop', mergeId }, answer([item]))), 'unavailable');
  assert.equal(await said(run({ action: 'agree_role', mergeId }, answer([{ ...item, higherRole: 'agreed' }]))), 'role_agreed');
  assert.equal(await said(run({ action: 'agree_role', mergeId }, { error: 'own_account_merge' }, 403)), 'own_account_merge');
  assert.equal((await run({ action: 'delete', mergeId }, answer([]))).status, 400);
});

test('the warning, the way back through sign-in, and the switch', () => {
  const person = parseCurrentPersonResponse({ person: { id: personId, status: 'active' }, accountMergeOpen: true });
  assert.match(renderToStaticMarkup(createElement(MergeAlert, { person: person! })), /role="alert".*\/accounts\/merge/);
  assert.equal(renderToStaticMarkup(createElement(MergeAlert, { person: { id: personId, status: 'active' } })), '');
  assert.equal(accountLoginReturn('/accounts/merge'), '/accounts/merge');
  assert.equal(accountLoginReturn('/accounts?returnTo=%2Faccounts%2Fmerge'), '/accounts?returnTo=%2Faccounts%2Fmerge');
  assert.equal(accountLoginReturn('/accounts?returnTo=%2Faccounts'), null);
  assert.equal(accountLoginDestination('/accounts/merge'), 'joining your two accounts');
  assert.equal(accountMergeEnabled('true'), true); assert.equal(accountMergeEnabled(undefined), false);
});
