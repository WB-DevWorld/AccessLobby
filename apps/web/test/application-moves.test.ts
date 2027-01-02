import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applicationMovesContract, handleMoveDecision, handleStartMove, parseApplicationMove, parseApplicationMoveState,
  parseOrganizationMoves, parsePersonMoves } from '../lib/application-moves';
import { parseWorkspaceQuery } from '../lib/organization-workspace';
import { ownedApplicationFilters } from '../lib/owned-application-page';

const app = '7c0d3b1e-5f43-4d0a-9a49-3a57f1b0c111', from = '1f2e3d4c-5b6a-4789-8abc-def012345678', to = '2f2e3d4c-5b6a-4789-8abc-def012345678';
const moveId = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d', person = '9b8a7c6d-5e4f-4a3b-9c2d-1e0f9a8b7c6d';
const origin = 'https://accesslobby.example.test';
const move = {
  id: moveId, application: { id: app, name: 'Shop', clientId: 'shop' }, from: { organizationId: from, name: 'Old company' },
  to: { kind: 'organization', organizationId: to, name: 'New company' }, requestedBy: person, requestedByName: 'Ama Mensah',
  secondOwner: { agreedBy: null }, acceptedBy: null, status: 'agreeing', createdAt: '2027-01-02T10:00:00Z', expiresAt: '2027-01-09T10:00:00Z',
  completesAt: null, closedAt: null, youCan: ['cancel'],
};
const state = { contract: applicationMovesContract, applicationId: app, owner: { kind: 'organization', organizationId: from }, move: null, lastMove: null,
  canStart: true, whyNot: null, recentSignIn: true, policy: { waitingDays: 7, agreementDays: 7 },
  choices: { organizations: [{ id: to, name: 'New company' }], people: [{ personId: person, name: null }] } };
function request(path: string, fields: Record<string, string>, sender = origin) {
  return new Request(origin + path, { method: 'POST', headers: { origin: sender, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(fields) });
}
const location = (response: Response) => { const url = new URL(response.headers.get('location')!); return url.pathname + url.search; };
const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

test('move parsers accept only bounded answers about the right app and side', () => {
  assert.equal(parseApplicationMove(move)?.to.kind, 'organization');
  assert.equal(parseApplicationMove({ ...move, to: { kind: 'person', personId: person, name: null } })?.to.kind, 'person');
  assert.equal(parseApplicationMove({ ...move, status: 'done' }), null);
  assert.equal(parseApplicationMove({ ...move, youCan: ['delete'] }), null);
  assert.equal(parseApplicationMove({ ...move, to: { kind: 'team' } }), null);
  assert.equal(parseApplicationMoveState(state, app)?.choices.people[0]?.personId, person);
  assert.equal(parseApplicationMoveState({ ...state, move }, app)?.move?.id, moveId);
  assert.equal(parseApplicationMoveState(state, from), null, 'another app');
  assert.equal(parseApplicationMoveState({ ...state, contract: 'other' }, app), null);
  assert.equal(parseApplicationMoveState({ ...state, whyNot: 'because' }, app), null);
  assert.equal(parseApplicationMoveState({ ...state, move: { ...move, id: 'x' } }, app), null);
  const org = { contract: applicationMovesContract, organizationId: from, recentSignIn: false, leaving: [move], arriving: [] };
  assert.equal(parseOrganizationMoves(org, from)?.leaving.length, 1);
  assert.equal(parseOrganizationMoves(org, to), null, 'leaving must leave this organization');
  assert.equal(parseOrganizationMoves({ ...org, organizationId: to, leaving: [], arriving: [move] }, to)?.arriving.length, 1);
  assert.equal(parseOrganizationMoves({ ...org, organizationId: from, leaving: [], arriving: [move] }, from), null);
  assert.equal(parsePersonMoves({ contract: applicationMovesContract, recentSignIn: true, moves: [move] }), null, 'only moves to a person');
  assert.equal(parsePersonMoves({ contract: applicationMovesContract, recentSignIn: true, moves: [] })?.moves.length, 0);
  // The pages keep their strict filters with a move notice.
  assert.equal(parseWorkspaceQuery({ move: 'accepted' })?.move, 'accepted');
  assert.equal(ownedApplicationFilters({ move: 'declined' })?.status, '');
});

test('an owner starts a move; success must name the same app and destination', async () => {
  const calls: { path: string; body?: object }[] = [];
  const dependencies = (reply: unknown, status = 200) => ({ hasSession: async () => true,
    api: async (path: string, init: { method: string; body?: object }) => { calls.push({ path, body: init.body }); return answer(reply, status); } });
  const path = `/apps/manage/${app}/move/action`;
  const started = await handleStartMove(request(path, { to: `organization:${to}` }), origin, app, dependencies({ contract: applicationMovesContract, move }));
  assert.equal(location(started), `/apps/manage/${app}?move=started`);
  assert.deepEqual(calls[0], { path: `/v1/applications/${app}/move`, body: { organizationId: to } });
  const wrong = await handleStartMove(request(path, { to: `person:${person}` }), origin, app, dependencies({ contract: applicationMovesContract, move }));
  assert.equal(location(wrong), `/apps/manage/${app}?move=unavailable`, 'a reply about another destination is not success');
  assert.deepEqual(calls[1]?.body, { personId: person });
  const refused = await handleStartMove(request(path, { to: `organization:${to}` }), origin, app, dependencies({ error: 'recent_sign_in_required' }, 403));
  assert.equal(location(refused), `/apps/manage/${app}?move=recent_sign_in_required`);
  assert.equal((await handleStartMove(request(path, { to: `team:${to}` }), origin, app, dependencies({}))).status, 400);
  assert.equal((await handleStartMove(request(path, { to: `organization:${to}`, extra: '1' }), origin, app, dependencies({}))).status, 400);
  assert.equal((await handleStartMove(request(path, { to: `organization:${to}` }, 'https://evil.example'), origin, app, dependencies({}))).status, 403);
  const signedOut = await handleStartMove(request(path, { to: `organization:${to}` }), origin, app, { hasSession: async () => false, api: async () => answer({}) });
  assert.equal(signedOut.status, 303);
  assert.equal(calls.length, 3, 'refused forms never reach the API');
});

test('a decision returns only to a known page and must be recorded as asked', async () => {
  const calls: { path: string; body?: object }[] = [];
  const dependencies = (reply: unknown, status = 200) => ({ hasSession: async () => true,
    api: async (path: string, init: { method: string; body?: object }) => { calls.push({ path, body: init.body }); return answer(reply, status); } });
  const page = `/organizations/${to}`;
  const accepted = { ...move, acceptedBy: person, youCan: ['decline'] };
  const ok = await handleMoveDecision(request('/apps/moves/action', { decision: 'accept', moveId, returnTo: page }), origin,
    dependencies({ contract: applicationMovesContract, move: accepted }));
  assert.equal(location(ok), `${page}?move=accepted`);
  assert.deepEqual(calls[0], { path: `/v1/application-moves/${moveId}/decision`, body: { decision: 'accept' } });
  const notRecorded = await handleMoveDecision(request('/apps/moves/action', { decision: 'accept', moveId, returnTo: page }), origin,
    dependencies({ contract: applicationMovesContract, move }));
  assert.equal(location(notRecorded), `${page}?move=unavailable`);
  const cancelled = await handleMoveDecision(request('/apps/moves/action', { decision: 'cancel', moveId, returnTo: '/apps/manage' }), origin,
    dependencies({ contract: applicationMovesContract, move: { ...move, status: 'cancelled', closedAt: '2027-01-02T11:00:00Z', youCan: [] } }));
  assert.equal(location(cancelled), '/apps/manage?move=cancelled');
  const closed = await handleMoveDecision(request('/apps/moves/action', { decision: 'decline', moveId, returnTo: page }), origin,
    dependencies({ error: 'application_move_closed' }, 409));
  assert.equal(location(closed), `${page}?move=application_move_closed`);
  for (const returnTo of ['https://evil.example/', '/account', `/organizations/${to}/people`, '//evil.example']) {
    assert.equal((await handleMoveDecision(request('/apps/moves/action', { decision: 'cancel', moveId, returnTo }), origin, dependencies({}))).status, 400, returnTo);
  }
  assert.equal((await handleMoveDecision(request('/apps/moves/action', { decision: 'approve', moveId, returnTo: page }), origin, dependencies({}))).status, 400);
  assert.equal(calls.length, 4);
});
