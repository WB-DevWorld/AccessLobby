import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { UnitNotice, UnitTree } from '../components/organization-units';
import { accountLoginReturn } from '../lib/auth-return';
import { arrangeUnits, handleOrganizationUnitAction, loadStructure, organizationUnitsContract as contract, parseStructure, parseUnitPageQuery,
  parseUnitApps, parseUnitPeople, unitAppRulesContract, unitPlaces } from '../lib/organization-units';

const uuid = (n: number) => `${String(n).padStart(8, '0')}-0000-4000-8000-000000000000`;
const org = uuid(99), origin = 'https://accesslobby.test', page = `/organizations/${org}/structure`;
const unit = (n: number, kind: string, name: string, parentId: string | null = null) =>
  ({ id: uuid(n), kind, name, parentId, revision: '1', memberCount: n, viewerIsMember: n === 3, viewerIsLead: false });
const answer = (units: unknown[]) => ({ contract, organization: { id: org, name: 'Harbour Foods' }, viewerRole: 'owner', units });
const units = [unit(1, 'branch', 'Accra'), unit(2, 'department', 'Sales', uuid(1)), unit(3, 'team', 'Vans', uuid(2)), unit(4, 'branch', 'Tema')];

test('the structure is drawn only from a complete answer without loops', () => {
  const data = parseStructure(answer(units), org)!;
  const placed = arrangeUnits(data.units);
  assert.deepEqual(placed.map(item => [item.depth, item.path]), [[0, 'Accra'], [1, 'Accra › Sales'], [2, 'Accra › Sales › Vans'], [0, 'Tema']]);
  for (const bad of [[unit(1, 'branch', 'Lost', uuid(8))], [unit(1, 'branch', 'A1', uuid(2)), unit(2, 'branch', 'B1', uuid(1))],
    [unit(1, 'squad', 'Kind')], [unit(1, 'team', 'x')], [units[0], units[0]]]) assert.equal(parseStructure(answer(bad), org), null);
  assert.equal(parseStructure({ ...answer(units), viewerRole: 'guest' }, org), null);
  assert.equal(parseStructure(answer(units), uuid(98)), null);
  const html = renderToStaticMarkup(createElement(UnitTree, { organizationId: org, units: placed }));
  assert.match(html, /<ul class="unit-tree"><li>.*Accra.*<ul class="unit-tree"><li>.*Sales.*<ul class="unit-tree"><li>.*Vans/);
  assert.match(html, /Branch · 1 person/); assert.match(html, /You are in this/);
});

test('a unit is offered only the places it can go', () => {
  const placed = arrangeUnits(parseStructure(answer(units), org)!.units), names = (list: { name: string }[]) => list.map(item => item.name);
  assert.deepEqual(names(unitPlaces(placed, 'branch', uuid(1))), ['Tema'], 'never itself or what it contains');
  assert.deepEqual(names(unitPlaces(placed, 'department', uuid(2))), ['Accra', 'Tema']);
  assert.deepEqual(names(unitPlaces(placed, 'team')), ['Accra', 'Sales', 'Vans', 'Tema']);
});

test('people pages and page filters accept only what was asked for', () => {
  const people = [{ personId: uuid(1), role: 'member', isLead: true }, { personId: uuid(2), role: 'owner', isLead: false }];
  const value = { contract, organizationId: org, unitId: uuid(3), list: 'members', viewerRole: 'owner', people, nextCursor: null };
  assert.equal(parseUnitPeople(value, org, uuid(3), 'members', {})?.people.length, 2);
  assert.equal(parseUnitPeople(value, org, uuid(3), 'candidates', {}), null);
  assert.equal(parseUnitPeople(value, org, uuid(4), 'members', {}), null);
  assert.equal(parseUnitPeople(value, org, uuid(3), 'members', { after: uuid(1) }), null);
  assert.equal(parseUnitPeople({ ...value, nextCursor: uuid(2) }, org, uuid(3), 'members', {}), null, 'a next page needs a full page');
  assert.deepEqual(parseUnitPageQuery({ find: '0000AB', addAfter: uuid(5), notice: 'saved' }),
    { people: { personIdPrefix: '0000ab' }, candidates: { after: uuid(5) }, notice: 'saved' });
  assert.deepEqual(parseUnitPageQuery({ find: ' Abed ' }), { people: { name: 'Abed' }, candidates: {} }, 'a name made of ID letters is a name');
  for (const bad of [{ find: 'a\u0000b' }, { find: 'a'.repeat(81) }, { after: 'x' }, { page: '2' }, { find: ['a', 'b'] }]) assert.equal(parseUnitPageQuery(bad), null);
});

test('an outage, a refusal and an ended session read differently', async () => {
  const load = (status: number, body: unknown = {}) => loadStructure(org, async () => Response.json(body, { status }));
  assert.equal((await load(200, answer(units))).state, 'ready'); assert.equal((await load(200, answer([]))).state, 'ready');
  assert.equal((await load(503)).state, 'unavailable'); assert.equal((await load(404)).state, 'not-found'); assert.equal((await load(401)).state, 'signed-out');
  assert.equal((await loadStructure(org, async () => { throw new Error('signed_out'); })).state, 'signed-out');
  assert.equal(renderToStaticMarkup(createElement(UnitNotice, { code: '<script>' })), '');
  assert.match(renderToStaticMarkup(createElement(UnitNotice, { code: 'stale_unit' })), /role="alert"/);
  assert.equal(accountLoginReturn(page), page); assert.equal(accountLoginReturn(`${page}/${uuid(1)}`), `${page}/${uuid(1)}`);
  for (const bad of [`${page}/action`, `${page}/`, `${page}?x=1`, `${page}/${uuid(1)}/x`, `/organizations/${'-'.repeat(36)}/structure`]) assert.equal(accountLoginReturn(bad), null);
});

type Sent = { path: string; method: string; body: object };
async function send(form: [string, string][], reply: { status?: number; body?: unknown } | Error = {}, over: { origin?: string; signedIn?: boolean } = {}) {
  const sent: Sent[] = [];
  const response = await handleOrganizationUnitAction(new Request(`${origin}${page}/action`, { method: 'POST',
    headers: { origin: over.origin ?? origin, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(form).toString() }), origin, org,
  { hasSession: async () => over.signedIn ?? true, api: async (path, init) => { sent.push({ path, ...init });
    if (reply instanceof Error) throw reply; return Response.json(reply.body ?? {}, { status: reply.status ?? 200 }); } });
  const location = response.headers.get('location');
  return { status: response.status, to: location && location.replace(origin, ''), sent };
}
const result = (n: number, changed = true) => ({ contract, organizationId: org, id: uuid(n), revision: '2', changed });

test('each form sends one change and claims success only for a confirmed answer', async () => {
  const create: [string, string][] = [['intent', 'create'], ['kind', 'team'], ['name', 'Vans'], ['parentId', '']];
  const made = await send(create, { status: 201, body: result(5) });
  assert.deepEqual(made.sent, [{ path: `/v1/organizations/${org}/units`, method: 'POST', body: { kind: 'team', name: 'Vans', parentId: null } }]);
  assert.equal(made.to, `${page}/${uuid(5)}?notice=created`);
  assert.equal((await send(create, { status: 409, body: { error: 'unit_name_taken' } })).to, `${page}?notice=unit_name_taken`);
  assert.equal((await send(create, { status: 500, body: { error: 'secret detail' } })).to, `${page}?notice=unavailable`);
  assert.equal((await send(create, new Error('lost'))).to, `${page}?notice=unavailable`);
  assert.equal((await send(create, { body: { ...result(5), contract: 'other' } })).to, `${page}?notice=unavailable`);

  const edit: [string, string][] = [['intent', 'update'], ['unitId', uuid(5)], ['expectedRevision', '1'], ['name', 'Vans'], ['parentId', uuid(1)]];
  const saved = await send(edit, { body: result(5) });
  assert.equal(saved.sent[0]!.method, 'PATCH'); assert.equal(saved.to, `${page}/${uuid(5)}?notice=saved`);
  assert.equal((await send(edit, { body: result(6) })).to, `${page}/${uuid(5)}?notice=unavailable`);
  assert.equal((await send(edit, { status: 404, body: { error: 'unit_not_found' } })).to, `${page}?notice=unit_not_found`);
  assert.equal((await send([['intent', 'close'], ['unitId', uuid(5)], ['expectedRevision', '1']], { body: result(5) })).to, `${page}?notice=closed`);

  const people: [string, string][] = [['intent', 'people'], ['unitId', uuid(5)], ['change', 'add']];
  const added = await send([...people, ['personId', uuid(1)], ['personId', uuid(2)]], { body: { contract, organizationId: org, unitId: uuid(5), change: 'add', changed: 2 } });
  assert.deepEqual(added.sent[0]!.body, { change: 'add', personIds: [uuid(1), uuid(2)] }); assert.equal(added.to, `${page}/${uuid(5)}?notice=add`);
  const none = await send(people); assert.equal(none.sent.length, 0); assert.equal(none.to, `${page}/${uuid(5)}?notice=choose_people`);
});

test('a form from elsewhere, a changed form and an ended session change nothing', async () => {
  const close: [string, string][] = [['intent', 'close'], ['unitId', uuid(5)], ['expectedRevision', '1']];
  for (const attempt of [await send(close, {}, { origin: 'https://evil.test' }), await send([...close, ['extra', '1']]), await send([...close, ['intent', 'close']]),
    await send([['intent', 'close'], ['unitId', '../x'], ['expectedRevision', '1']]), await send([['intent', 'constructor']]), await send(close, {}, { signedIn: false })]) {
    assert.equal(attempt.sent.length, 0); assert(!attempt.to?.includes('notice=closed'));
  }
  assert.equal((await send(close, { status: 401 })).status, 303);
});

test('an app is given to or stopped for a whole team in one confirmed change (UNIT-002)', async () => {
  const apps = { contract: unitAppRulesContract, organizationId: org, unitId: uuid(5),
    rules: [{ id: uuid(1), installationId: uuid(2), applicationName: 'Studio', capabilities: ['finance'], days: 90, createdAt: '2026-12-22T00:00:00.000Z',
      renews: true, endingSoon: 0, firstEnd: null }],
    available: [{ installationId: uuid(3), applicationName: 'Shop' }] };
  assert.deepEqual(parseUnitApps(apps, org, uuid(5)), { rules: [{ id: uuid(1), applicationName: 'Studio', capabilities: ['finance'], days: 90, renews: true,
    endingSoon: 0, firstEnd: null }], available: apps.available });
  for (const bad of [{ ...apps, unitId: uuid(6) }, { ...apps, contract }, { ...apps, rules: [{ ...apps.rules[0], capabilities: ['root'] }] },
    { ...apps, rules: [{ ...apps.rules[0], days: 0 }] }, { ...apps, available: null }, { ...apps, rules: [{ ...apps.rules[0], renews: 'yes' }] },
    { ...apps, rules: [{ ...apps.rules[0], endingSoon: -1 }] }]) assert.equal(parseUnitApps(bad, org, uuid(5)), null);

  const here = `${page}/${uuid(5)}`, saved = (changed = true) => ({ contract: unitAppRulesContract, organizationId: org, unitId: uuid(5), id: uuid(1), changed });
  const give: [string, string][] = [['intent', 'give-app'], ['unitId', uuid(5)], ['installationId', uuid(3)], ['days', '90'], ['capability', 'finance'], ['capability', 'sales.read']];
  const given = await send(give, { status: 201, body: saved() });
  assert.deepEqual(given.sent, [{ path: `/v1/organizations/${org}/units/${uuid(5)}/app-rules`, method: 'POST',
    body: { installationId: uuid(3), capabilities: ['finance', 'sales.read'], days: 90, renews: false } }]);
  assert.equal(((await send([...give, ['renews', 'yes']], { status: 201, body: saved() })).sent[0]!.body as { renews?: boolean }).renews, true);
  assert.equal((await send([...give, ['renews', 'maybe']])).sent.length, 0);
  assert.equal(given.to, `${here}?notice=given`);
  assert.equal((await send(give, { status: 409, body: { error: 'unit_app_rule_exists' } })).to, `${here}?notice=unit_app_rule_exists`);
  assert.equal((await send(give, { body: result(1) })).to, `${here}?notice=unavailable`);
  for (const form of [give.slice(0, 4), [...give, ['capability', 'finance']], [...give.slice(0, 4), ['capability', 'root']], give.map(([k, v]) => [k, k === 'days' ? '401' : v]),
    give.map(([k, v]) => [k, k === 'installationId' ? '' : v])] as [string, string][][]) {
    const attempt = await send(form); assert.equal(attempt.sent.length, 0); assert.equal(attempt.to, `${here}?notice=invalid_unit_app_rule`);
  }
  const stop: [string, string][] = [['intent', 'stop-app'], ['unitId', uuid(5)], ['ruleId', uuid(1)]];
  const stopped = await send(stop, { body: saved() });
  assert.equal(stopped.sent[0]!.path, `/v1/organizations/${org}/units/${uuid(5)}/app-rules/${uuid(1)}/retire`); assert.equal(stopped.to, `${here}?notice=stopped`);
  assert.equal((await send(stop, { body: saved(false) })).to, `${here}?notice=unchanged`);
  assert.equal((await send([...stop, ['capability', 'finance']])).sent.length, 0);
  // RENEW-001: renewing answers with its own contract.
  const renew: [string, string][] = [['intent', 'renew-app'], ['unitId', uuid(5)], ['ruleId', uuid(1)]];
  const renewal = (changed: boolean) => ({ contract: 'accesslobby.rule-renewals.v0.1', kind: 'unit', ruleId: uuid(1), renewed: 1, people: 1, changed });
  const renewed = await send(renew, { body: renewal(true) });
  assert.equal(renewed.sent[0]!.path, `/v1/organizations/${org}/units/${uuid(5)}/app-rules/${uuid(1)}/renew`); assert.equal(renewed.to, `${here}?notice=renewed`);
  assert.equal((await send(renew, { body: renewal(false) })).to, `${here}?notice=unchanged`);
  assert.equal((await send(renew, { body: saved() })).to, `${here}?notice=unavailable`);
});
