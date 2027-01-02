import assert from 'node:assert/strict';
import test from 'node:test';
import type { CurrentIdentityResult } from '../lib/current-identity-model';
import { newOrganization, organizationChoiceContract, organizationChoicePage, organizationChoiceStatus, parseOrganizationChoice } from '../lib/organization-choice';
import { handleOrganizationChoice } from '../lib/organization-choice-action';
import { handleOrganizationCreateAction } from '../lib/organization-profile';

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

test('an app may suggest a known organization type and nothing else', () => {
  assert.equal(organizationChoicePage('sample-app', 'business'), '/apps/connected/sample-app/organization?type=business');
  for (const type of [undefined, null, '', 'supplier', 'https://evil.test', ['business']]) assert.equal(organizationChoicePage('sample-app', type), '/apps/connected/sample-app/organization');
});

test('a new organization is offered only when it is in the list and not shared yet', () => {
  const choice = parseOrganizationChoice(payload, 'sample-app')!;
  assert.equal(newOrganization(choice, b)?.name, 'Second');
  for (const id of [a, undefined, [b], '55555555-5555-4555-8555-555555555555']) assert.equal(newOrganization(choice, id), null);
});

test('creating on the way from an app returns to its choice page and shares nothing', async () => {
  const calls: string[] = [];
  const create = async (fields: Record<string, string>, reply: () => Response, who: CurrentIdentityResult = identity) => handleOrganizationCreateAction(
    new Request(`${origin}/organizations/create/action`, { method: 'POST', headers: { origin, 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ name: 'Ama Stores', organizationType: 'business', businessCategory: '', clientId: 'sample-app', ...fields }) }), origin,
    { getIdentity: async () => who, api: async (path, init) => { calls.push(path); assert.equal(Object.hasOwn(init!.body!, 'clientId'), false); return reply(); } });
  const made = () => Response.json({ id: b.toUpperCase(), name: 'Ama Stores', role: 'owner', organizationType: 'business', businessCategory: null }, { status: 201 });
  const to = async (response: Promise<Response>) => (await response).headers.get('location');
  assert.equal(await to(create({}, made)), `${page}?type=business&created=${b}`);
  assert.deepEqual(calls, ['/v1/organizations'], 'the choice is a separate step that the person takes');
  assert.equal(await to(create({ name: 'x' }, made)), `${page}?type=business&error=invalid_organization_name`);
  assert.equal(await to(create({ organizationType: 'supplier' }, made)), `${page}?error=invalid_organization_type`);
  assert.equal(await to(create({}, () => { throw new Error('reset'); })), `${page}?type=business&error=action_unconfirmed`);
  const ended = new URL((await to(create({}, made, { state: 'signed-out' })))!);
  assert.deepEqual([ended.searchParams.get('notice'), ended.searchParams.get('returnTo')], ['action_not_saved', '/apps/connected/sample-app/organization?type=business']);
  const before = calls.length;
  for (const clientId of ['', 'accesslobby-web', '../x', 'https://evil.test']) assert.equal((await create({ clientId }, made)).status, 400);
  assert.equal(calls.length, before);
});
