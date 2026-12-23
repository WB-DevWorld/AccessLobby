import assert from 'node:assert/strict';
import test from 'node:test';
import type { CurrentIdentityResult } from '../lib/current-identity-model';
import { organizationChoiceContract, organizationChoiceStatus, parseOrganizationChoice } from '../lib/organization-choice';
import { handleOrganizationChoice } from '../lib/organization-choice-action';

const origin = 'https://account.example.test', page = `${origin}/apps/connected/sample-app/organization`;
const identity: CurrentIdentityResult = { state: 'ready', person: { id: '22222222-2222-4222-8222-222222222222', status: 'active' } };
const a = '33333333-3333-4333-8333-333333333333', b = '44444444-4444-4444-8444-444444444444';
const payload = { contract: organizationChoiceContract, clientId: 'sample-app', applicationName: 'Sample',
  choice: { state: 'chosen', organizationId: a, version: 2, chosenAt: '2026-12-22T10:00:00.000Z' },
  organizations: [{ id: a, name: 'First', role: 'owner' }, { id: b, name: 'Second', role: 'member' }], truncated: false, launchUrl: 'https://sample.example.com/' };
const request = (fields: Record<string, string> = {}, from = origin) => new Request(`${origin}/apps/connected/organization/action`, { method: 'POST',
  headers: { origin: from, 'content-type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams({ clientId: 'sample-app', expectedVersion: '2', organization: b, ...fields }) });

test('the choice is read strictly and each state says what the app sees', () => {
  const chosen = parseOrganizationChoice(payload, 'sample-app')!;
  assert.equal(organizationChoiceStatus(chosen, 'Sample'), 'Sample sees only First.');
  assert.match(organizationChoiceStatus({ ...chosen, organizations: [] }, 'Sample'), /which is suspended/);
  const state = (value: string, version = 2) => parseOrganizationChoice({ ...payload, choice: { state: value, organizationId: null, version } }, 'sample-app')!;
  assert.equal(organizationChoiceStatus(state('none'), 'Sample'), 'Sample sees none of your organizations.');
  assert.match(organizationChoiceStatus(state('ended'), 'Sample'), /Choose again/);
  assert.match(organizationChoiceStatus(state('not_chosen', 0), 'Sample'), /all your organizations/);
  for (const bad of [null, { ...payload, contract: 'x' }, { ...payload, clientId: 'other' }, { ...payload, choice: { ...payload.choice, organizationId: null } },
    { ...payload, choice: { state: 'not_chosen', organizationId: null, version: 1 } }, { ...payload, choice: { state: 'none', organizationId: a, version: 1 } },
    { ...payload, organizations: [payload.organizations[0], payload.organizations[0]] }]) assert.equal(parseOrganizationChoice(bad, 'sample-app'), null);
  assert.equal(parseOrganizationChoice({ ...payload, launchUrl: 'javascript:alert(1)' }, 'sample-app')!.launchUrl, null);
});

test('saving sends one organization or none, and reports the confirmed outcome', async () => {
  const save = async (fields: Record<string, string>, reply: (init: { body: object }) => Response) => (await handleOrganizationChoice(request(fields), origin,
    { getIdentity: async () => identity, api: async (path, init) => { assert.equal(path, '/v1/account/connections/sample-app/organization'); return reply(init); } })).headers.get('location');
  const ok = (organizationId: string | null, changed = true) => Response.json({ contract: organizationChoiceContract, clientId: 'sample-app', organizationId, version: 3, changed });
  assert.equal(await save({}, init => { assert.deepEqual(init.body, { expectedVersion: 2, organizationId: b }); return ok(b); }), `${page}?notice=saved`);
  assert.equal(await save({ organization: 'none' }, init => { assert.deepEqual(init.body, { expectedVersion: 2, organizationId: null }); return ok(null, false); }), `${page}?notice=unchanged`);
  assert.equal(await save({}, () => ok(a)), `${page}?notice=unavailable`, 'a reply about another organization is not a success');
  assert.equal(await save({}, () => Response.json({ error: 'organization_choice_changed' }, { status: 409 })), `${page}?notice=organization_choice_changed`);
  assert.equal(await save({}, () => { throw new Error('reset'); }), `${page}?notice=unavailable`);
  assert.equal(await save({}, () => Response.json({ error: 'app_connection_not_found' }, { status: 404 })), `${origin}/apps/connected?notice=app_connection_not_found`);
  assert.match((await save({}, () => new Response(null, { status: 401 })))!, /action_not_saved/);
});

test('cross-origin, incomplete and signed-out requests never reach the API', async () => {
  const api = async () => { throw new Error('must not call'); };
  const run = async (value: Request, who: CurrentIdentityResult = identity) => handleOrganizationChoice(value, origin, { getIdentity: async () => who, api });
  assert.equal((await run(request({}, 'https://attacker.invalid'))).status, 403);
  for (const fields of [{ organization: '' }, { organization: 'all' }, { clientId: 'accesslobby-web' }, { expectedVersion: '-1' }, { extra: '1' }] as Record<string, string>[]) {
    assert.equal((await run(request(fields))).status, 400);
  }
  assert.match((await run(request(), { state: 'signed-out' })).headers.get('location')!, /action_not_saved/);
});
