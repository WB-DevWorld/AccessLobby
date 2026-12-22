import assert from 'node:assert/strict';
import test from 'node:test';
import { accountLoginReturn } from '../lib/auth-return';
import { organizationChoiceStatus, parseWorkApps } from '../lib/organization-sharing';
import { handleWorkAppAction } from '../lib/organization-sharing-action';

const origin = 'https://web.example.test', organization = 'c81b1db0-98b3-4e61-9922-e1bedfefba12', id = 'd81b1db0-98b3-4e61-9922-e1bedfefba13', hash = 'a'.repeat(64);
const contract = 'accesslobby.organization-sharing.v0.1', installs = 'accesslobby.organization-installations.v0.1', path = `/organizations/${organization}/work-apps`;
const app = { installationId: id, revision: '2', state: 'confirmed', applicationId: id, app: 'Work tools', company: 'Outside Tools Ltd', privacyNoticeUrl: 'https://tools.example.test/privacy', companyChecked: true,
  offerEndsAt: null, requests: [{ requestId: id, purposeCode: 'sign_in', wording: 'One.\nTwo.', wordingHash: hash, choice: 'not_asked' }] };
const answer = { contract, organization: { id: organization, name: 'Clinic' }, applications: [app] };

test('the organization’s apps are checked before anything is shown, and only a yes reads as allowed', () => {
  assert.equal(parseWorkApps(answer, organization)?.applications[0]?.requests.length, 1);
  assert.equal(parseWorkApps(answer, id), null);
  for (const bad of [{ state: 'ended' }, { revision: '0' }, { privacyNoticeUrl: 'javascript:alert(1)' }, { requests: [{ ...app.requests[0], choice: 'yes' }] }]) assert.equal(parseWorkApps({ ...answer, applications: [{ ...app, ...bad }] }, organization), null, JSON.stringify(bad));
  for (const choice of ['refused', 'withdrawn', 'not_asked', 'request_changed'] as const) assert.notEqual(organizationChoiceStatus(choice).tone, 'success');
  assert.equal(accountLoginReturn(path), path);
});

test('each choice sends exactly one request, and an unconfirmed result is never called saved', async () => {
  const sent: unknown[] = [];
  const run = (form: Record<string, string>, reply: () => Response, from = origin, session = true) => handleWorkAppAction(new Request(`${origin}${path}/action`, { method: 'POST',
    headers: { origin: from, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(form) }), organization, origin, { hasSession: async () => session, api: async (url, init) => { sent.push([url, init.body]); return reply(); } });
  const notice = async (...args: Parameters<typeof run>) => (await run(...args)).headers.get('location')?.replace(`${origin}${path}?notice=`, '');
  const state = (value: string) => () => Response.json({ contract: installs, installation: { state: value } }), offer = { installationId: id, revision: '2' };
  assert.equal(await notice({ ...offer, choice: 'accept', workspace: ' clinic-42 ' }, state('confirmed')), 'accept');
  assert.deepEqual(sent.at(-1), [`/v1/organization-installations/${id}/confirmation`, { expectedRevision: '2', decision: 'accept', workspaceBindingRef: 'clinic-42' }]);
  assert.equal(await notice({ ...offer, choice: 'decline', workspace: '' }, state('declined')), 'decline');
  assert.deepEqual(sent.at(-1), [`/v1/organization-installations/${id}/confirmation`, { expectedRevision: '2', decision: 'decline' }]);
  assert.equal(await notice({ ...offer, choice: 'end' }, state('ended')), 'end');
  assert.deepEqual(sent.at(-1), [`/v1/organization-installations/${id}/end`, { expectedRevision: '2' }]);
  assert.equal(await notice({ ...offer, choice: 'end' }, state('confirmed')), 'unavailable');
  const ask = { applicationId: id, purposeCode: 'sign_in', requestId: id, wordingHash: hash, choice: 'allowed' };
  assert.equal(await notice(ask, () => Response.json({ contract, choice: 'allowed', changed: true })), 'allowed');
  assert.deepEqual(sent.at(-1), [`/v1/organizations/${organization}/sharing-decisions`, ask]);
  assert.equal(await notice(ask, () => Response.json({ contract, choice: 'allowed', changed: false })), 'unchanged');
  assert.equal(await notice(ask, () => Response.json({ contract, choice: 'refused', changed: true })), 'unavailable');
  assert.equal(await notice(ask, () => Response.json({ error: 'sharing_request_changed' }, { status: 409 })), 'sharing_request_changed');
  const calls = sent.length;
  assert.equal(await notice({ ...offer, choice: 'accept', workspace: 'x' }, state('confirmed')), 'invalid_workspace');
  assert.equal((await run(ask, state('x'), 'https://evil.example')).status, 403);
  for (const bad of [{ ...ask, choice: 'maybe' }, { ...ask, installationId: id }, { ...offer, choice: 'end', revision: 'x' }]) assert.equal((await run(bad as Record<string, string>, state('x'))).status, 400);
  assert.match((await run(ask, state('x'), origin, false)).headers.get('location')!, /notice=action_not_saved/);
  assert.equal(sent.length, calls);
});
