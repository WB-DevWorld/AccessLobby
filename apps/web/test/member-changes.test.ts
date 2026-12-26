import assert from 'node:assert/strict';
import { test } from 'node:test';
import { handleEmailInvitationAction } from '../lib/email-invitation-action';
import { emailList } from '../lib/email-list';
import { handleMemberChangeAction, loadMemberChangePreview, memberChangeHref, memberChangeQuery, parseMemberChangePreview } from '../lib/member-changes';
import type { CurrentIdentityResult } from '../lib/current-identity-model';

const origin = 'https://accesslobby.example.test', org = '11111111-1111-4111-8111-111111111111', me = '22222222-2222-4222-8222-222222222222',
  ama = '33333333-3333-4333-8333-333333333333', kofi = '44444444-4444-4444-8444-444444444444';
const identity: CurrentIdentityResult = { state: 'ready', person: { id: me, status: 'active' } };
const contract = 'accesslobby.organization-member-changes.v0.1';
const item = (personId: string, extra = {}) => ({ personId, role: 'member', joinedAt: '2026-12-22T10:00:00.000Z', blocked: null, invitationsWithdrawn: 0, stopsManagingApps: false, unitsLeft: [], entryEnds: [], companyAccess: [], ...extra });
const preview = (people: object[], extra = {}) => ({ contract, organizationId: org, viewerRole: 'owner', change: 'remove', people, organizationApps: { total: 0, names: [] }, ...extra });
const post = (fields: [string, string][]) => new Request(`${origin}/x`, { method: 'POST', headers: { origin, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields) });

test('the selection in the page address is checked before anything is read', () => {
  assert.deepEqual(memberChangeQuery({ change: 'remove', person: ama }), { change: 'remove', people: [ama] });
  assert.deepEqual(memberChangeQuery({ change: 'owner', person: [ama, kofi.toUpperCase()] }), { change: 'owner', people: [ama, kofi] });
  assert.equal(memberChangeQuery({ change: 'remove' }), 'none');
  for (const value of [{}, { change: 'ban', person: ama }, { change: 'remove', person: 'x' }, { change: 'remove', person: [ama, ama] }, { change: 'remove', person: ama, extra: '1' }]) {
    assert.equal(memberChangeQuery(value), null);
  }
  assert.equal(memberChangeHref(org, { change: 'remove', people: [ama, kofi] }), `/organizations/${org}/members/change?change=remove&person=${ama}&person=${kofi}`);
});

test('a preview is shown only when it answers exactly for the people asked about', async () => {
  const asked = { change: 'remove' as const, people: [ama, kofi] };
  const access = [{ application: 'Stock app', permission: 'Edit prices' }];
  const good = preview([item(ama, { companyAccess: access }), item(kofi, { role: null, joinedAt: null, blocked: 'not_a_member' })]);
  assert.deepEqual(parseMemberChangePreview(good, org, asked)?.people[0]?.companyAccess, access);
  for (const bad of [null, preview([item(ama)]), preview([item(kofi), item(ama)]), { ...good, change: 'owner' }, { ...good, organizationId: ama },
    preview([item(ama), item(kofi, { blocked: 'because' })]), preview([item(ama), item(kofi, { role: null })]), preview([item(ama), item(kofi, { companyAccess: [{}] })]), preview([item(ama), item(kofi, { unitsLeft: [1] })])]) {
    assert.equal(parseMemberChangePreview(bad, org, asked), null);
  }
  const load = async (status: number) => (await loadMemberChangePreview(org, asked, async () => Response.json({}, { status }))).state;
  assert.deepEqual([await load(401), await load(403), await load(503), await load(200)], ['signed-out', 'not-allowed', 'unavailable', 'unavailable']);
});

test('confirming sends the roles the page showed, and only a full answer counts as done', async () => {
  const calls: { path: string; init: object }[] = [];
  const run = async (fields: [string, string][], reply: object, status = 200) => handleMemberChangeAction(post(fields), origin, org,
    { getIdentity: async () => identity, api: async (path, init) => { calls.push({ path, init }); return Response.json(reply, { status }); } });
  const where = async (response: Promise<Response>) => (await response).headers.get('location')!.replace(origin, '');
  const both: [string, string][] = [['change', 'remove'], ['person', `${ama}:member`], ['person', `${kofi}:administrator`]];
  const results = (...statuses: string[]) => ({ contract, organizationId: org, change: 'remove', results: statuses.map((status, index) => ({ personId: [ama, kofi][index], status })) });
  const members = `/organizations/${org}?section=members`;
  assert.equal(await where(run(both, results('changed', 'changed'))), `/organizations/${org}/leavers?notice=removed`);
  assert.deepEqual(calls[0], { path: `/v1/organizations/${org}/member-changes`, init: { method: 'POST', body: { change: 'remove',
    people: [{ personId: ama, expectedRole: 'member' }, { personId: kofi, expectedRole: 'administrator' }] } } });
  assert.equal(await where(run(both, results('changed', 'not_changed'))), `${members}&error=members_partly_changed`);
  assert.equal(await where(run(both, results('changed'))), `${members}&error=action_unconfirmed`);
  assert.equal(await where(run(both, { error: 'member_change_blocked' }, 409)), `${members}&error=member_change_blocked`);
  const leave: [string, string][] = [['change', 'remove'], ['person', `${me}:owner`]];
  assert.equal(await where(run(leave, { contract, organizationId: org, change: 'remove', results: [{ personId: me, status: 'changed' }] })), '/contexts?notice=leave');
  assert.equal(await where(run(leave, { error: 'last_owner' }, 409)), `/organizations/${org}?error=last_owner`);
  const before = calls.length;
  for (const fields of [[['change', 'remove']], [['change', 'ban'], ['person', `${ama}:member`]], [['change', 'remove'], ['person', ama]], [['change', 'remove'], ['person', `${ama}:member`], ['x', '1']]] as [string, string][][]) {
    assert.equal((await run(fields, {})).status, 400);
  }
  assert.equal(calls.length, before);
});

test('a typed list of addresses is split, counted once each and refused as a whole when one is wrong', async () => {
  assert.deepEqual(emailList(' Ama@example.test,kofi@example.test;\n\nama@example.test  nope '), { emails: ['ama@example.test', 'kofi@example.test'], invalid: ['nope'] });
  const bodies: object[] = [];
  const run = async (emails: string, reply: object = {}, status = 200) => (await handleEmailInvitationAction(post([['intent', 'create-many'], ['emails', emails], ['role', 'member'], ['inviterName', '']]), origin, org,
    { getIdentity: async () => identity, api: async (path, init) => { bodies.push({ path, ...init }); return Response.json(reply, { status }); } })).headers.get('location')!.replace(origin, '');
  const list = `/organizations/${org}?section=email-invitations`, done = { contract: 'accesslobby.organization-email-invitation-batch.v0.1', organizationId: org, created: 2, alreadyWaiting: 0, leftOutYourself: false };
  assert.equal(await run('ama@example.test nope'), `${list}&error=invalid_email_invitation_list`);
  assert.equal(await run(Array.from({ length: 51 }, (_, i) => `p${i}@example.test`).join('\n')), `${list}&error=invalid_email_invitation_list`);
  assert.equal(bodies.length, 0);
  assert.equal(await run('ama@example.test\nkofi@example.test', done), `${list}&notice=invited_all`);
  assert.deepEqual(bodies, [{ path: `/v1/organizations/${org}/email-invitations/batch`, method: 'POST', body: { emails: ['ama@example.test', 'kofi@example.test'], role: 'member' } }]);
  assert.equal(await run('ama@example.test', { ...done, alreadyWaiting: 1 }), `${list}&notice=invited_some`);
  assert.equal(await run('ama@example.test', { ...done, created: 0 }), `${list}&notice=invited_none`);
  assert.equal(await run('ama@example.test', {}), `${list}&error=action_unconfirmed`);
  assert.equal(await run('ama@example.test', { error: 'daily_invitation_limit' }, 429), `${list}&error=daily_invitation_limit`);
});
