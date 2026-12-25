import assert from 'node:assert/strict';
import test from 'node:test';
import { handleAppServiceAnswer, handlePersonAgentAction } from '../lib/agent-permission-action';
import { agentPermissionStatus, parseApplicationMachineAccess, parsePersonAgent, parsePersonAgents } from '../lib/agent-permissions';
import { handleMachineIdentityAction } from '../lib/machine-identity-action';
import { marketHasFigures, parseMarketInsights } from '../lib/market-insights';
import { parseSharingRecord } from '../lib/sharing-record';

const origin = 'https://web.example.test', id = 'b81b1db0-98b3-4e61-9922-e1bedfefba11', app = 'c81b1db0-98b3-4e61-9922-e1bedfefba12', permission = 'd81b1db0-98b3-4e61-9922-e1bedfefba13';
const at = '2026-12-24T10:00:00.000Z', later = '2027-01-24T10:00:00.000Z';
const service = { id: permission, kind: 'service', name: 'Order sync', purpose: 'Copies orders every night.', organization: { id, name: 'Report company' }, requestedAccess: 'write', access: null,
  state: 'requested', serviceWorking: true, requestedAt: at, expiresAt: null };
const access = (over = {}) => ({ contract: 'accesslobby.application-machine-access.v0.1', application: { id: app, name: 'Shop' }, truncated: false, services: [{ ...service, ...over }] });
const allowed = { access: 'read', state: 'allowed', expiresAt: later };
const own = { id: permission, agent: { id, name: 'Report writer', organizationName: null }, application: { clientId: 'shop', name: 'Shop' }, access: 'read', allowedAt: at, expiresAt: later, endedAt: null, endReason: null, state: 'allowed' };
const asked = { id: app, agent: { id, name: 'Report writer' }, application: { name: 'Shop' }, summary: 'Cancel order 1042.', requestedAt: at, answerBy: later, useBy: null, state: 'waiting' };
const agent = (over = {}) => ({ contract: 'accesslobby.person-agents.v0.1', agent: { id, name: 'Report writer', purpose: 'Writes the weekly report.', organizationName: null, mine: false, expiresAt: later, working: true },
  applications: [{ id: app, clientId: 'shop', name: 'Shop', access: 'write' }], permissions: [own], changes: [asked], ...over });
const post = (form: Record<string, string>, from = origin) => new Request(`${origin}/x/action`, { method: 'POST', headers: { origin: from, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(form) });
const location = (response: Response) => response.headers.get('location')?.replace(origin, '');

test('agent permission answers are checked before anything is shown', () => {
  assert.equal(parseApplicationMachineAccess(access(), app)?.services[0]!.organizationName, 'Report company');
  assert.equal(parseApplicationMachineAccess(access(), id), null, 'Another app is refused');
  assert.equal(parseApplicationMachineAccess(access({ state: 'allowed' }), app), null, 'A yes without its limits is refused');
  assert.equal(parsePersonAgent(agent(), id)?.applications.length, 1);
  assert.equal(parsePersonAgent(agent(), app), null);
  assert.equal(parsePersonAgents({ contract: 'accesslobby.person-agents.v0.1', truncated: false, changes: [], permissions: [{ ...own, state: 'ended' }] }), null, 'An end needs its time');
  assert.equal(parsePersonAgents({ contract: 'accesslobby.person-agents.v0.1', truncated: false, changes: [asked], permissions: [{ ...own, access: 'ask' }] })?.changes[0]!.summary, 'Cancel order 1042.');
  for (const bad of [undefined, [{ ...asked, summary: '' }], [{ ...asked, state: 'done' }]]) assert.equal(parsePersonAgent(agent({ changes: bad }), id), null, 'A question that cannot be read is an outage, not "none"');
  assert.equal(agentPermissionStatus({ ...own, state: 'ended', endReason: 'disconnected' } as never).text, 'You disconnected the app.');
});

test('an app\'s answer sends an exact body and claims only what the reply shows', async () => {
  const sent: unknown[] = [];
  const run = (form: Record<string, string>, reply: () => Response, session = true, from = origin) => handleAppServiceAnswer(post(form, from), origin, app,
    { hasSession: async () => session, api: async (path, init) => { sent.push([path, init.body]); return reply(); } });
  const page = `/apps/manage/${app}/agents`, yes = { permissionId: permission, answer: 'approved', access: 'read', days: '30' };
  assert.equal(location(await run(yes, () => Response.json({ ...access(allowed), changed: true }))), `${page}?notice=approved`);
  assert.deepEqual(sent[0], [`/v1/applications/${app}/machine-access/${permission}/answer`, { answer: 'approved', access: 'read', days: 30 }]);
  assert.equal(location(await run(yes, () => Response.json({ ...access(), changed: true }))), `${page}?notice=unavailable`);
  assert.equal(location(await run(yes, () => Response.json({ ...access(allowed), changed: false }))), `${page}?notice=unchanged`);
  assert.equal(location(await run({ permissionId: permission, answer: 'refused' }, () => Response.json({ error: 'machine_app_request_closed' }, { status: 409 }))), `${page}?notice=machine_app_request_closed`);
  assert.match(location(await run(yes, () => Response.json({}), false))!, /action_not_saved/);
  const count = sent.length;
  assert.equal((await run(yes, () => Response.json({}), true, 'https://elsewhere.test')).status, 403);
  for (const bad of [{ ...yes, extra: '1' }, { ...yes, answer: 'maybe' }, { ...yes, permissionId: 'x' }]) assert.equal((await run(bad, () => Response.json({}))).status, 400);
  assert.equal(sent.length, count);
});

test('a person allows and stops an agent, and the agent\'s owner asks for an app', async () => {
  const sent: unknown[] = [];
  const dependencies = (reply: () => Response) => ({ hasSession: async () => true, api: async (path: string, init: { body: object }) => { sent.push([path, init.body]); return reply(); } });
  const page = `/apps/agents/${id}`, allow = { intent: 'allow', agentId: id, clientId: 'shop', access: 'read', days: '7' }, stop = { intent: 'stop', agentId: id, permissionId: permission };
  const run = (form: Record<string, string>, reply: () => Response) => handlePersonAgentAction(post(form), origin, dependencies(reply));
  assert.equal(location(await run(allow, () => Response.json({ ...agent(), permissionId: permission }))), `${page}?notice=allowed`);
  assert.deepEqual(sent[0], [`/v1/account/agents/${id}/permissions`, { clientId: 'shop', access: 'read', days: 7 }]);
  assert.equal(location(await run(allow, () => Response.json({ ...agent(), permissionId: app }))), `${page}?notice=unavailable`);
  assert.equal(location(await run(stop, () => Response.json({ contract: 'accesslobby.person-agents.v0.1', permissionId: permission, stopped: true, changed: true }))), `${page}?notice=stopped`);
  assert.equal(location(await run(stop, () => Response.json({}))), `${page}?notice=unavailable`, 'A stop is claimed only when the answer says so');
  const reply = { intent: 'answer', agentId: id, changeId: app, answer: 'allowed' }, saved = (over = {}) => () => Response.json({ contract: 'accesslobby.person-agents.v0.1', changeId: app, answer: 'allowed', changed: true, ...over });
  assert.equal(location(await run(reply, saved())), `${page}?notice=change_allowed`);
  assert.deepEqual(sent.at(-1), [`/v1/account/agent-changes/${app}/answer`, { answer: 'allowed' }]);
  assert.equal(location(await run(reply, saved({ answer: 'refused' }))), `${page}?notice=unavailable`, 'Another answer than the one sent is not claimed');
  assert.equal(location(await run({ ...reply, answer: 'refused' }, () => Response.json({ error: 'agent_change_expired' }, { status: 409 }))), `${page}?notice=agent_change_expired`);
  for (const bad of [{ ...reply, answer: 'maybe' }, { ...reply, changeId: 'x' }]) assert.equal((await run(bad, saved())).status, 400);
  for (const bad of [{ ...stop, permissionId: 'x' }, { ...allow, extra: '1' }, { ...allow, agentId: '../me' }]) assert.equal((await run(bad, () => Response.json({}))).status, 400);
  const asked = await handleMachineIdentityAction(post({ intent: 'ask-app', id, clientId: ' shop ', access: 'read' }), origin, dependencies(() => Response.json({ error: 'machine_app_not_found' }, { status: 404 })));
  assert.deepEqual(sent.at(-1), [`/v1/machine-identities/${id}/app-requests`, { clientId: 'shop', access: 'read' }]);
  assert.equal(location(asked), `/apps/manage/agents/${id}?notice=machine_app_not_found`);
});

test('market figures arrive rounded and small numbers arrive hidden, or nothing is shown', () => {
  const none = { joined: null, joinedBefore: null, seen: null, returnedShare: null };
  const data = (market: object, mine: object = {}) => ({ contract: 'accesslobby.market-insights.v0.1', application: { id: app, name: 'Shop' }, countedAt: at, periodDays: 28, minimum: 5, minimumOwners: 5, rounding: 10,
    market: { ...none, ...market }, own: { ...none, joined: 0, ...mine } });
  assert.equal(marketHasFigures(parseMarketInsights(data({}), app)!), false);
  assert.equal(marketHasFigures(parseMarketInsights(data({ seen: 240, returnedShare: 45 }, { seen: 37 }), app)!), true);
  for (const bad of [data({ seen: 241 }), data({ seen: 0 }), data({}, { seen: 3 }), data({ returnedShare: 43 }), { ...data({}), minimumOwners: 2 }]) assert.equal(parseMarketInsights(bad, app), null);
  assert.equal(parseMarketInsights(data({}), id), null);
});

test('the sharing record is read exactly or not at all', () => {
  const item = { clientId: 'shop', name: 'Shop', firstConnectedAt: at, lastSignedInAt: at, disconnectedAt: null, organizationChoices: [{ organizationName: null, none: true, chosenAt: at }], agentPermissions: [] };
  const data = (over = {}) => ({ contract: 'accesslobby.sharing-record.v0.1', truncated: false, apps: [{ ...item, ...over }] });
  assert.equal(parseSharingRecord(data())?.apps[0]!.organizationChoices.length, 1);
  assert.equal(parseSharingRecord(data({ organizationChoices: [{ organizationName: null, none: false, chosenAt: at }] })), null, 'A missing name must not read as "no organization"');
  assert.equal(parseSharingRecord({ ...data(), contract: 'x' }), null);
});
