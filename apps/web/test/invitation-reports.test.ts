import assert from 'node:assert/strict';
import { test } from 'node:test';
import { adminInvitationReportsContract, handleReportDecision, parseInvitationReports } from '../lib/admin-invitation-reports';
import { handleContextAction } from '../lib/context-action';
import { handleEmailInvitationAction } from '../lib/email-invitation-action';
import { handleInvitationReport, parseInvitationLink } from '../lib/invitation-links';
import { organizationChoiceLabel, parseOrganizationFacts, sharedNames } from '../lib/organization-facts';
import type { CurrentIdentityResult } from '../lib/current-identity-model';

const origin = 'https://accesslobby.example.test', org = '11111111-1111-4111-8111-111111111111', other = '44444444-4444-4444-8444-444444444444',
  person = '22222222-2222-4222-8222-222222222222', id = '33333333-3333-4333-8333-333333333333';
const identity: CurrentIdentityResult = { state: 'ready', person: { id: person, status: 'active' } };
const at = '2026-12-22T10:00:00.000Z';
const post = (path: string, fields: Record<string, string>, from = origin) => new Request(`${origin}${path}`, { method: 'POST',
  headers: { origin: from, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields) });
const facts = { organizationType: 'cooperative', typeStatus: 'self_described', businessCategory: null, createdAt: at };
const link = (extra = {}) => ({ contract: 'accesslobby.invitation-link.v0.1', canRespond: true, invitation: { id, organizationId: org,
  organizationName: 'Example', role: 'member', status: 'pending', expiresAt: at, decidedAt: null, ...extra } });

test('names shared by two organizations are found despite case and spacing, and only those are marked', () => {
  const list = [{ id: org, name: 'Example  Shop' }, { id: other, name: ' example shop' }, { id: person, name: 'Third' }];
  const shared = sharedNames(list);
  assert.deepEqual([...shared].sort(), [org, other].sort());
  assert.equal(organizationChoiceLabel(list[0]!, shared), 'Example  Shop (ID 11111111)');
  assert.equal(organizationChoiceLabel(list[2]!, shared), 'Third');
  // The same organization listed twice (a membership and an invitation) is one organization.
  assert.equal(sharedNames([list[0]!, { ...list[0]! }]).size, 0);
  assert.deepEqual(parseOrganizationFacts(facts), facts);
  for (const value of [null, {}, { ...facts, createdAt: 'yesterday' }, { ...facts, typeStatus: 'checked' }]) assert.equal(parseOrganizationFacts(value), null);
});

test('the invitation shows the inviter when the API supplies one, and an earlier API still works', () => {
  const full = parseInvitationLink(link({ organization: facts, inviter: { name: 'Ama', role: 'owner' }, sameNameAsYours: true, reported: false }), id)!.invitation;
  assert.deepEqual([full.inviter, full.organization, full.sameNameAsYours, full.reported], [{ name: 'Ama', role: 'owner' }, facts, true, false]);
  const old = parseInvitationLink(link(), id)!.invitation;
  assert.deepEqual([old.inviter, old.organization, old.sameNameAsYours, old.reported], [null, null, false, false]);
  assert.equal(parseInvitationLink(link({ inviter: { name: 'Ama', role: 'boss' } }), id)!.invitation.inviter, null);
});

test('a report is sent once with a reason, only from this site, and is claimed only when confirmed', async () => {
  const calls: object[] = [], path = `/invitations/${id}/report`;
  const run = (fields: Record<string, string>, reply: object, status = 200, from = origin) => handleInvitationReport(post(path, fields, from), origin, id,
    { getIdentity: async () => identity, api: async (target, init) => { calls.push({ target, ...init }); return Response.json(reply, { status }); } });
  const where = async (response: Promise<Response>) => new URL((await response).headers.get('location')!).search;
  const done = { contract: 'accesslobby.invitation-report.v0.1', invitationId: id, reported: true, declined: true, changed: true };
  assert.equal((await run({ reason: 'unwanted' }, done, 200, 'https://evil.example')).status, 403);
  assert.equal(await where(run({}, done)), '?notice=choose_reason');
  assert.equal((await run({ reason: 'other' }, done)).status, 400);
  assert.equal((await run({ reason: 'unwanted', note: 'x' }, done)).status, 400);
  assert.equal(calls.length, 0);
  assert.equal(await where(run({ reason: 'unwanted' }, done)), '?notice=reported');
  assert.deepEqual(calls, [{ target: `/v1/invitations/${id}/report`, method: 'POST', body: { reason: 'unwanted' } }]);
  assert.equal(await where(run({ reason: 'unwanted' }, {})), '?notice=unavailable');
  assert.equal(await where(run({ reason: 'unwanted' }, { error: 'x' }, 503)), '?notice=unavailable');
  assert.match((await run({ reason: 'unwanted' }, {}, 401)).headers.get('location')!, /\/auth\/login\?returnTo=/);
});

test('an inviter name is optional, trimmed and sent only when given', async () => {
  const bodies: unknown[] = [];
  const api = async (_path: string, init?: { method?: string; body?: object }) => { bodies.push(init?.body); return Response.json({ error: 'invalid_inviter_name' }, { status: 400 }); };
  const email = { intent: 'create', email: 'ada@example.test', role: 'member' };
  for (const inviterName of ['', ' Ama Mensah ']) {
    const response = await handleEmailInvitationAction(post('/x', { ...email, inviterName }), origin, org, { getIdentity: async () => identity, api });
    assert.match(response.headers.get('location')!, /error=invalid_inviter_name/);
  }
  await handleContextAction(post('/contexts/action', { intent: 'invite', organizationId: org, personId: other, role: 'member', inviterName: 'Ama' }), origin,
    { getIdentity: async () => identity, api, select: async () => new Response() });
  assert.deepEqual(bodies, [{ email: 'ada@example.test', role: 'member' }, { email: 'ada@example.test', role: 'member', inviterName: 'Ama Mensah' },
    { personId: other, role: 'member', inviterName: 'Ama' }]);
});

const report = { id, status: 'open', reason: 'impersonation', createdAt: at, closedAt: null, invitationId: id, closedBy: null, reference: null, reporterPersonId: person,
  organization: { id: org, name: 'Example', status: 'active', createdAt: at, reports: 2 }, inviter: { personId: other, name: null, status: 'active', reports: 3 } };
const queue = (row = {}, patch = {}) => ({ contract: adminInvitationReportsContract, status: 'open', canManage: true, historyDays: 90, nextCursor: null, reports: [{ ...report, ...row }], ...patch });

test('operators see only complete reports, and a decision is claimed only when the API confirms it', async () => {
  assert.equal(parseInvitationReports(queue())?.reports[0]?.inviter.reports, 3);
  for (const value of [null, queue({ reason: 'other' }), queue({ closedAt: at }), queue({ status: 'closed' }), queue({ inviter: {} }), queue({}, { contract: 'x' })]) {
    assert.equal(parseInvitationReports(value), null);
  }
  const access = (managePeople: boolean) => async () => ({ state: 'ready', access: { capabilities: { managePeople } } }) as never;
  const fields = { reportId: id, outcome: 'action_taken', reference: 'ticket:rep-1' };
  const run = (body: Record<string, string>, reply: object, status = 200, allowed = true) => handleReportDecision(post('/admin/invitation-reports/action', body), origin,
    { getAccess: access(allowed), api: async () => Response.json(reply, { status }) });
  const notice = async (response: Promise<Response>) => new URL((await response).headers.get('location')!).searchParams.get('notice');
  const done = { contract: adminInvitationReportsContract, changed: true, report: { ...report, status: 'action_taken', closedAt: at } };
  assert.equal((await run(fields, done, 200, false)).status, 403);
  assert.equal(await notice(run({ ...fields, reference: 'free text' }, done)), 'invalid_report_decision');
  assert.equal(await notice(run(fields, done)), 'action_taken');
  assert.equal(await notice(run(fields, { ...done, changed: false })), 'unchanged');
  assert.equal(await notice(run(fields, { ...done, report })), 'unavailable');
  assert.equal(await notice(run(fields, { error: 'invitation_report_closed' }, 409)), 'invitation_report_closed');
  assert.equal(await notice(run(fields, { error: 'own_report_decision_forbidden' }, 403)), 'own_report_decision_forbidden');
});
