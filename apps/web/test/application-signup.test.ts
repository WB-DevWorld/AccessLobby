import assert from 'node:assert/strict';
import { test } from 'node:test';
import { adminContract, parseAdminAccess, type AdminAccess } from '../lib/admin-model';
import { applicationSignupContract, effectiveSignup, signupChangeEffect, handleOperatorSignupChange, handleOwnerSignupChange,
  parseApplicationSignupDetail, parseApplicationSignupPage } from '../lib/application-signup';
import { parseAvailableApplications } from '../lib/applications';
import { entryDescription } from '../components/app-cards';

const id = '7c0d3b1e-5f43-4d0a-9a49-3a57f1b0c111', origin = 'https://accesslobby.example.test';
const app = { id, clientId: 'signup-fixture', name: 'Fixture app', status: 'active', admission: 'authenticated_open',
  signup: { open: true, version: '1', changedAt: null, changedBy: null, changedAs: null, reference: null } };
const detail = { contract: applicationSignupContract, application: app, members: 3, accessLobbySignupOpen: true, canChange: true };
const closedApp = { ...app, signup: { ...app.signup, open: false, version: '2', changedAt: '2026-12-13T19:00:00Z', changedBy: id, changedAs: 'owner' } };
function request(fields: Record<string, string>, from = origin, path = `/apps/manage/${id}/signup/action`) {
  return new Request(origin + path, { method: 'POST', headers: { origin: from, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(fields) });
}
const location = (response: Response) => new URL(response.headers.get('location')!).pathname + new URL(response.headers.get('location')!).search;

test('sign-up detail and list parsers keep only bounded fields and never offer a switch for AccessLobby itself', () => {
  assert.deepEqual(parseApplicationSignupDetail(detail)?.application.signup.open, true);
  assert.equal(parseApplicationSignupDetail({ ...detail, application: { ...app, signup: { ...app.signup, version: '0' } } }), null);
  assert.equal(parseApplicationSignupDetail({ ...detail, application: { ...app, signup: { ...app.signup, reference: 'free text!' } } }), null);
  assert.equal(parseApplicationSignupDetail({ ...detail, application: { ...app, clientId: 'accesslobby-web' } }), null);
  assert.equal(parseApplicationSignupDetail({ ...detail, application: { ...app, clientId: 'accesslobby-web' }, canChange: false })?.canChange, false);
  assert.equal(parseApplicationSignupDetail({ ...detail, contract: 'other' }), null);
  assert.equal(parseApplicationSignupDetail({ ...detail, members: -1 }), null);
  const page = parseApplicationSignupPage({ contract: applicationSignupContract, accessLobbySignupOpen: false,
    applications: [{ ...closedApp, members: 2 }], nextCursor: null });
  assert.equal(page?.applications[0]?.members, 2);
  assert.equal(parseApplicationSignupPage({ contract: applicationSignupContract, accessLobbySignupOpen: false,
    applications: [{ ...closedApp }], nextCursor: null }), null);
});

type Rules = Parameters<typeof effectiveSignup>[0];
const rules = (admission: Rules['admission'], open: boolean, status: Rules['status'] = 'active'): Rules => ({ status, admission, signup: { open } });

test('the effective state names every rule that decides, for both entry policies and both switches', () => {
  const label = (admission: Rules['admission'], open: boolean, platform: boolean) => effectiveSignup(rules(admission, open), platform).label;
  assert.equal(label('authenticated_open', false, true), 'Closed to new members');
  assert.equal(label('authenticated_open', false, false), 'Closed to new members');
  assert.equal(label('authenticated_open', true, false), 'Open to existing AccessLobby accounts');
  assert.equal(label('authenticated_open', true, true), 'Open');
  assert.equal(label('grant_required', false, true), 'Closed, entry by grant');
  assert.equal(label('grant_required', true, false), 'Existing accounts, entry by grant');
  assert.equal(label('grant_required', true, true), 'Open, entry by grant');
  for (const open of [true, false]) for (const platform of [true, false]) {
    const restricted = effectiveSignup(rules('grant_required', open), platform).detail;
    // Entry always needs a current grant, so the page may never promise otherwise.
    assert.match(restricted, /current entry grant/);
    assert.doesNotMatch(restricted, /anyone can|nobody new|existing members can/i);
    assert.doesNotMatch(effectiveSignup(rules('authenticated_open', open), platform).detail, /grant/);
    // A platform-wide close is always said out loud.
    for (const admission of ['authenticated_open', 'grant_required'] as const) {
      assert.equal(/closed for everyone right now/.test(effectiveSignup(rules(admission, open), platform).detail), !platform);
    }
  }
  assert.match(effectiveSignup(rules('grant_required', false), true).detail, /even for the first time/);
});

test('an app that is not active never reads as one people can enter', () => {
  for (const status of ['requested', 'suspended', 'cancelled'] as const) {
    assert.match(effectiveSignup(rules('authenticated_open', true, status), true).detail, /nobody can enter/);
  }
});

test('the confirmation describes the state the change would produce', () => {
  for (const admission of ['authenticated_open', 'grant_required'] as const) for (const platform of [true, false]) {
    for (const open of [true, false]) {
      assert.ok(signupChangeEffect(rules(admission, open), platform).startsWith(effectiveSignup(rules(admission, !open), platform).detail));
    }
  }
  assert.match(signupChangeEffect(rules('grant_required', true), true), /Existing grants and sessions are kept/);
  assert.doesNotMatch(signupChangeEffect(rules('authenticated_open', true), true), /grant/);
});

test('app owners change their own app sign-up; success is bound to the asked-for state', async () => {
  const calls: { path: string; body: object }[] = [];
  const deps = { hasSession: async () => true, api: async (path: string, init: { method: string; body: object }) => {
    calls.push({ path, body: init.body });
    return Response.json({ contract: applicationSignupContract, application: closedApp, changed: true, members: 3, accessLobbySignupOpen: true });
  } };
  const fields = { intent: 'change-signup', open: 'false', expectedVersion: '1' };
  const response = await handleOwnerSignupChange(request(fields), origin, id, deps);
  assert.equal(response.status, 303);
  assert.equal(location(response), `/apps/manage/${id}?signup=closed`);
  assert.deepEqual(calls, [{ path: `/v1/applications/${id}/signup`, body: { open: false, expectedVersion: '1' } }]);
  // A reply that does not show the asked-for state is not reported as success.
  const wrong = await handleOwnerSignupChange(request({ ...fields, open: 'true' }), origin, id, deps);
  assert.equal(location(wrong), `/apps/manage/${id}?signup=unavailable`);
  const stale = await handleOwnerSignupChange(request(fields), origin, id, { hasSession: async () => true,
    api: async () => Response.json({ error: 'stale_signup_change' }, { status: 409 }) });
  assert.equal(location(stale), `/apps/manage/${id}?signup=stale_signup_change`);
  // Refusals before forwarding.
  assert.equal((await handleOwnerSignupChange(request(fields, 'https://other.example'), origin, id, deps)).status, 403);
  assert.equal((await handleOwnerSignupChange(request({ ...fields, extra: '1' }), origin, id, deps)).status, 400);
  assert.equal((await handleOwnerSignupChange(request({ ...fields, expectedVersion: '0' }), origin, id, deps)).status, 400);
  assert.equal((await handleOwnerSignupChange(request(fields), origin, 'not-an-id', deps)).status, 404);
  const signedOut = await handleOwnerSignupChange(request(fields), origin, id, { ...deps, hasSession: async () => false });
  assert.equal(signedOut.status, 303);
  assert.equal(calls.length, 2);
});

test('operators need the sign-up capability and a reference; step-up refusals ask for verification', async () => {
  const access: AdminAccess = { contract: adminContract, roles: ['application_operator'], capabilities: { read: true,
    reviewApplications: false, activateApplications: true, manageRegistration: true } };
  const page = `/admin/applications/${id}/signup/action`;
  const fields = { intent: 'change-signup', open: 'false', expectedVersion: '1', reference: 'close-001' };
  let forwarded = 0;
  const deps = { getAccess: async () => ({ state: 'ready' as const, access }), api: async () => { forwarded++;
    return Response.json({ contract: applicationSignupContract, application: closedApp, changed: true, members: 3, accessLobbySignupOpen: true }); } };
  const ok = await handleOperatorSignupChange(request(fields, origin, page), origin, id, deps);
  assert.equal(location(ok), `/admin/applications/${id}/signup?notice=closed`);
  assert.equal((await handleOperatorSignupChange(request({ ...fields, reference: '' }, origin, page), origin, id, deps)).status, 400);
  const reader: AdminAccess = { contract: adminContract, roles: ['support_reader'], capabilities: { read: true, reviewApplications: false } };
  assert.equal((await handleOperatorSignupChange(request(fields, origin, page), origin, id,
    { ...deps, getAccess: async () => ({ state: 'ready' as const, access: reader }) })).status, 403);
  assert.equal(forwarded, 1);
  const stepUp = await handleOperatorSignupChange(request(fields, origin, page), origin, id, { ...deps,
    api: async () => Response.json({ error: 'operator_step_up_required' }, { status: 403 }) });
  assert.equal(location(stepUp), `/admin/applications/${id}/signup?notice=operator_step_up_required`);
});

test('the console capability follows the owner’s choice: owners, admins and application operators', () => {
  const body = (roles: string[], manageRegistration: boolean) => ({ contract: adminContract, roles, capabilities: { read: true,
    reviewApplications: false, activateApplications: roles.includes('application_operator'), managePeople: roles.includes('identity_operator'),
    manageRoles: roles.some(role => ['platform_admin', 'platform_owner'].includes(role)), manageGovernanceRoles: roles.includes('platform_owner'),
    manageRegistration } });
  assert.ok(parseAdminAccess(body(['application_operator'], true)));
  assert.equal(parseAdminAccess(body(['application_operator'], false)), null);
  assert.equal(parseAdminAccess(body(['identity_operator'], true)), null);
  assert.ok(parseAdminAccess(body(['platform_admin'], true)));
});

test('app cards say when an app is not taking new members', () => {
  const [card] = parseAvailableApplications({ contract: 'accesslobby.applications.v0.1', applications: [
    { id, name: 'Fixture app', admission: 'authenticated_open', admitted: false, signupClosed: true }] })!;
  assert.equal(card?.signupClosed, true);
  assert.equal(parseAvailableApplications({ contract: 'accesslobby.applications.v0.1', applications: [
    { id, name: 'Fixture app', admission: 'authenticated_open', admitted: true, signupClosed: true }] }), null);
});

test('app cards give the reason that applies to this person', () => {
  const card = (fields: object) => {
    const apps = parseAvailableApplications({ contract: 'accesslobby.applications.v0.1',
      applications: [{ id, name: 'Fixture app', admission: 'grant_required', admitted: false, ...fields }] });
    return apps && entryDescription(apps[0]!);
  };
  // A current grant admits even when sign-up is closed, so the grant is the next step.
  for (const closed of [{}, { signupClosed: true }]) {
    assert.equal(card(closed), 'You can’t enter yet. The team that runs this app decides who can.');
    assert.match(card({ ...closed, grantEnded: 'expired' })!, /has expired.*renew/);
    assert.match(card({ ...closed, grantEnded: 'revoked' })!, /was removed/);
  }
  assert.equal(card({ admitted: true }), 'Entry granted to you');
  const open = { admission: 'authenticated_open' };
  assert.match(card({ ...open, signupClosed: true })!, /^Not taking new members/);
  assert.equal(card({ ...open, admitted: true, membersOnly: true }), 'You can enter because you joined earlier. New sign-up is closed.');
  assert.equal(card({ ...open, admitted: true }), 'Open to signed-in people');
  // Contradictory answers are refused rather than shown.
  for (const bad of [{ admitted: true, grantEnded: 'expired' }, { grantEnded: 'other' }, { membersOnly: true }, { membersOnly: false }]) {
    assert.equal(card(bad), null);
  }
});
