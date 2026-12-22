import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applicationTransfersContract, handleOrganizationTransferDecision, handleOwnerTransferAction,
  parseApplicationTransferState, parseIncomingTransfers } from '../lib/application-transfers';
import { parseWorkspaceQuery } from '../lib/organization-workspace';

const app = '7c0d3b1e-5f43-4d0a-9a49-3a57f1b0c111', org = '1f2e3d4c-5b6a-4789-8abc-def012345678';
const transferId = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d', person = '9b8a7c6d-5e4f-4a3b-9c2d-1e0f9a8b7c6d';
const origin = 'https://accesslobby.example.test';
const transfer = { id: transferId, applicationId: app, clientId: 'agency-app', applicationName: 'Agency app', fromPersonId: person,
  organizationId: org, organizationName: 'Receiving company', status: 'pending', createdAt: '2026-12-21T19:00:00Z', expiresAt: '2026-12-28T19:00:00Z' };
const state = { contract: applicationTransfersContract, applicationId: app, owner: { kind: 'person' }, transfer: null,
  eligibleOrganizations: [{ id: org, name: 'Receiving company' }] };
function request(path: string, fields: Record<string, string>, from = origin) {
  return new Request(origin + path, { method: 'POST', headers: { origin: from, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(fields) });
}
const location = (response: Response) => { const url = new URL(response.headers.get('location')!); return url.pathname + url.search; };

test('transfer state parsers accept only bounded, matching answers', () => {
  assert.deepEqual(parseApplicationTransferState(state, app)?.eligibleOrganizations, [{ id: org, name: 'Receiving company' }]);
  assert.equal(parseApplicationTransferState({ ...state, transfer }, app)?.transfer?.organizationName, 'Receiving company');
  assert.deepEqual(parseApplicationTransferState({ ...state, owner: { kind: 'organization', organizationId: org, organizationName: 'Co' } }, app)?.owner,
    { kind: 'organization', organizationId: org, organizationName: 'Co' });
  assert.equal(parseApplicationTransferState(state, org), null, 'another app');
  assert.equal(parseApplicationTransferState({ ...state, contract: 'other' }, app), null);
  assert.equal(parseApplicationTransferState({ ...state, owner: { kind: 'team' } }, app), null);
  assert.equal(parseApplicationTransferState({ ...state, transfer: { ...transfer, status: 'accepted' } }, app), null);
  assert.equal(parseApplicationTransferState({ ...state, eligibleOrganizations: [{ id: 'x', name: 'y' }] }, app), null);
  const incoming = { contract: applicationTransfersContract, organizationId: org, transfers: [transfer] };
  assert.equal(parseIncomingTransfers(incoming, org)?.length, 1);
  assert.equal(parseIncomingTransfers({ ...incoming, transfers: [{ ...transfer, organizationId: app }] }, org), null);
  assert.equal(parseIncomingTransfers(incoming, app), null);
  // The organization page keeps its filters valid with a transfer notice.
  assert.equal(parseWorkspaceQuery({ transfer: 'accepted' })?.transfer, 'accepted');
  assert.equal(parseWorkspaceQuery({ section: 'members', transfer: 'declined' })?.section, 'members');
});

test('the app owner asks an organization or withdraws, and success must match the request', async () => {
  const calls: { path: string; body?: object }[] = [];
  const deps = { hasSession: async () => true, api: async (path: string, init: { method: string; body?: object }) => {
    calls.push({ path, ...(init.body ? { body: init.body } : {}) });
    if (path.endsWith('/transfer/cancel')) return Response.json({ contract: applicationTransfersContract, transferId, status: 'cancelled' });
    return Response.json({ contract: applicationTransfersContract, transfer });
  } };
  const page = `/apps/manage/${app}/transfer/action`;
  const asked = await handleOwnerTransferAction(request(page, { intent: 'request', organizationId: org }), origin, app, deps);
  assert.equal(asked.status, 303);
  assert.equal(location(asked), `/apps/manage/${app}?transfer=requested`);
  const withdrawn = await handleOwnerTransferAction(request(page, { intent: 'cancel' }), origin, app, deps);
  assert.equal(location(withdrawn), `/apps/manage/${app}?transfer=cancelled`);
  assert.deepEqual(calls, [{ path: `/v1/applications/${app}/transfer`, body: { organizationId: org } }, { path: `/v1/applications/${app}/transfer/cancel` }]);
  // An answer for another organization is not reported as success.
  const other = '2f2e3d4c-5b6a-4789-8abc-def012345678';
  const mismatch = await handleOwnerTransferAction(request(page, { intent: 'request', organizationId: other }), origin, app, deps);
  assert.equal(location(mismatch), `/apps/manage/${app}?transfer=unavailable`);
  const refused = await handleOwnerTransferAction(request(page, { intent: 'request', organizationId: org }), origin, app,
    { hasSession: async () => true, api: async () => Response.json({ error: 'application_transfer_pending' }, { status: 409 }) });
  assert.equal(location(refused), `/apps/manage/${app}?transfer=application_transfer_pending`);
  // Refusals before forwarding.
  const before = calls.length;
  assert.equal((await handleOwnerTransferAction(request(page, { intent: 'request', organizationId: org }, 'https://other.example'), origin, app, deps)).status, 403);
  assert.equal((await handleOwnerTransferAction(request(page, { intent: 'request', organizationId: org, extra: '1' }), origin, app, deps)).status, 400);
  assert.equal((await handleOwnerTransferAction(request(page, { intent: 'request', organizationId: 'nope' }), origin, app, deps)).status, 400);
  assert.equal((await handleOwnerTransferAction(request(page, { intent: 'cancel', organizationId: org }), origin, app, deps)).status, 400);
  assert.equal((await handleOwnerTransferAction(request(page, { intent: 'cancel' }), origin, 'not-an-id', deps)).status, 404);
  assert.equal((await handleOwnerTransferAction(request(page, { intent: 'cancel' }), origin, app, { ...deps, hasSession: async () => false })).status, 303);
  assert.equal(calls.length, before, 'nothing invalid was forwarded');
});

test('an organization manager accepts or declines; the reply must name the same request and organization', async () => {
  const page = `/organizations/${org}/transfers/action`;
  const deps = (status: string, organizationId = org) => ({ hasSession: async () => true,
    api: async () => Response.json({ contract: applicationTransfersContract, transferId, applicationId: app, organizationId, status }) });
  assert.equal(location(await handleOrganizationTransferDecision(request(page, { decision: 'accept', transferId }), origin, org, deps('accepted'))),
    `/organizations/${org}?transfer=accepted`);
  assert.equal(location(await handleOrganizationTransferDecision(request(page, { decision: 'decline', transferId }), origin, org, deps('declined'))),
    `/organizations/${org}?transfer=declined`);
  assert.equal(location(await handleOrganizationTransferDecision(request(page, { decision: 'accept', transferId }), origin, org, deps('declined'))),
    `/organizations/${org}?transfer=unavailable`);
  assert.equal(location(await handleOrganizationTransferDecision(request(page, { decision: 'accept', transferId }), origin, org, deps('accepted', app))),
    `/organizations/${org}?transfer=unavailable`);
  const closed = { hasSession: async () => true, api: async () => Response.json({ error: 'application_transfer_closed' }, { status: 409 }) };
  assert.equal(location(await handleOrganizationTransferDecision(request(page, { decision: 'accept', transferId }), origin, org, closed)),
    `/organizations/${org}?transfer=application_transfer_closed`);
  assert.equal((await handleOrganizationTransferDecision(request(page, { decision: 'maybe', transferId }), origin, org, deps('accepted'))).status, 400);
  assert.equal((await handleOrganizationTransferDecision(request(page, { decision: 'accept' }), origin, org, deps('accepted'))).status, 400);
  assert.equal((await handleOrganizationTransferDecision(request(page, { decision: 'accept', transferId }, 'https://evil.example'), origin, org, deps('accepted'))).status, 403);
});
