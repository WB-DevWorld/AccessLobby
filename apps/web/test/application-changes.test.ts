import assert from 'node:assert/strict';
import test from 'node:test';
import { adminApplicationChangesContract, applicationChangeContract, applicationChangeNotices, changedSettings, changeReviewNotices, handleApplicationChange, handleChangeReview,
  parseApplicationChange, parseWaitingApplicationChanges } from '../lib/application-changes';
import { operatorStepUpError } from '../lib/operator-step-up';

const id = '11111111-1111-4111-8111-111111111111', changeId = '22222222-2222-4222-8222-222222222222', origin = 'https://app.example.test', hash = 'a'.repeat(64);
const from = { redirectUri: 'https://old.example.com/callback', logoutUri: 'https://old.example.com/', backchannelLogoutUri: null, admission: 'authenticated_open' };
const to = { ...from, redirectUri: 'https://new.example.com/callback', logoutUri: 'https://new.example.com/' };
const change = { id: changeId, status: 'requested', revision: 2, requestedAt: '2026-12-25T10:00:00.000Z', note: 'We are moving to a new domain.', from, to,
  proof: { host: '_accesslobby.new.example.com', value: 'accesslobby-verification=abc', checkedAt: null }, reviewedAt: null, reviewNote: null, problem: null, closedAt: null };
const payload = { contract: applicationChangeContract, application: { id, clientId: 'example', name: 'Example app', platform: 'web', configurationHash: hash }, current: from,
  canChange: true, peopleWithoutGrant: 3, change };

test('a change for another app, an unknown state or an unsafe address is not shown', () => {
  assert.equal(parseApplicationChange(payload, id)?.change?.status, 'requested');
  assert.equal(parseApplicationChange({ ...payload, change: null }, id)?.change, null);
  assert.equal(parseApplicationChange(payload, changeId), null);
  for (const bad of [{ status: 'fine' }, { problem: 'other' }, { to: { ...to, redirectUri: 'javascript:alert(1)' } }, { to: { ...to, admission: 'all' } }, { proof: undefined }, { revision: -1 }]) {
    assert.equal(parseApplicationChange({ ...payload, change: { ...change, ...bad } }, id), null);
  }
});

test('only what changes is listed, in words', () => {
  assert.deepEqual(changedSettings({ from, to: { ...from, admission: 'grant_required', backchannelLogoutUri: 'https://old.example.com/out' } } as Parameters<typeof changedSettings>[0]),
    [{ label: 'Backchannel logout URL', from: 'None', to: 'https://old.example.com/out' }, { label: 'Who can enter', from: 'Anyone signed in to AccessLobby', to: 'Only people you give access' }]);
});

test('the reviewer’s list is refused whole when one row is malformed', () => {
  const row = { ...change, application: { id, clientId: 'example', name: 'Example app', organization: null, people: 4 }, requestedBy: id, yours: false, canDecide: true };
  const list = (rows: object[]) => ({ contract: adminApplicationChangesContract, truncated: false, changes: rows });
  assert.equal(parseWaitingApplicationChanges(list([row]))?.changes[0]?.canDecide, true);
  assert.equal(parseWaitingApplicationChanges(list([row, { ...row, canDecide: 'yes' }])), null);
});

type Reply = () => Response;
const post = (path: string, fields: Record<string, string>, from = origin) => new Request(`${origin}${path}`, { method: 'POST', body: new URLSearchParams(fields), headers: { origin: from } });
const send = async (fields: Record<string, string>, reply: Reply = () => Response.json(payload), options: { origin?: string; signedIn?: boolean } = {}) => {
  const calls: { path: string; body: object }[] = [];
  const response = await handleApplicationChange(post(`/apps/manage/${id}/change/action`, fields, options.origin), origin, id,
    { hasSession: async () => options.signedIn ?? true, api: async (path, init) => { calls.push({ path, body: init.body }); return reply(); } });
  return { status: response.status, notice: new URL(response.headers.get('location') ?? origin).searchParams.get('notice'), calls };
};
const ask = { intent: 'request', redirectUri: ` ${to.redirectUri} `, logoutUri: to.logoutUri, backchannelLogoutUri: '', admission: 'grant_required', note: 'We are moving.', expectedConfigurationHash: hash };
const step = (intent: string) => ({ intent, changeId, expectedRevision: '2' });

test('each owner form reaches its own route with what the person saw', async () => {
  const base = `/v1/applications/${id}/change`;
  assert.deepEqual(await send(ask), { status: 303, notice: 'requested', calls: [{ path: base, body: { redirectUri: to.redirectUri, logoutUri: to.logoutUri,
    backchannelLogoutUri: null, admission: 'grant_required', note: 'We are moving.', expectedConfigurationHash: hash } }] });
  const switching = () => Response.json({ ...payload, change: { ...change, status: 'switching' } });
  for (const [intent, path, notice, reply] of [['prove', 'proof', 'proved', undefined], ['withdraw', 'withdraw', 'withdrawn', undefined], ['switch', 'switch', 'switching', switching]] as const) {
    assert.deepEqual(await send(step(intent), reply), { status: 303, notice, calls: [{ path: `${base}/${changeId}/${path}`, body: { expectedRevision: 2 } }] });
  }
  // The approval no longer counted, so the API sent it back for review. That is not a started switch.
  assert.equal((await send(step('switch'))).notice, 'application_change_moved_on');
});

test('a refused, unknown or lost answer is told apart, and unsafe requests never reach the API', async () => {
  assert.equal((await send(step('prove'), () => Response.json({ error: 'origin_proof_missing' }, { status: 409 }))).notice, 'origin_proof_missing');
  assert.equal((await send(ask, () => Response.json({ error: 'odd' }, { status: 500 }))).notice, 'unavailable');
  assert.equal((await send(ask, () => { throw new Error('lost'); })).notice, 'unavailable');
  assert.equal((await send(ask, undefined, { signedIn: false })).notice, 'action_not_saved');
  assert.deepEqual((await send(ask, undefined, { origin: 'https://other.example.test' })).calls, []);
  for (const bad of [{ ...ask, extra: '1' }, { ...step('prove'), changeId: '../x' }, step('toString'), { ...step('switch'), expectedRevision: '-1' }]) {
    const result = await send(bad);
    assert.deepEqual([result.status, result.calls], [400, []]);
  }
});

const review = async (fields: Record<string, string>, reply: Reply, state: object = { state: 'ready', access: {} }) => {
  const calls: { path: string; body: object }[] = [];
  const response = await handleChangeReview(post('/admin/changes/action', fields), origin, { getAccess: async () => state as never,
    api: async (path, init) => { calls.push({ path, body: init.body }); return reply(); } });
  return { status: response.status, location: response.headers.get('location'), calls };
};
const decide = (intent: string, note: string) => ({ ...step(intent), reference: 'ticket:123', note });
const decided = (status: string) => () => Response.json({ contract: adminApplicationChangesContract, id: changeId, status });

test('a reviewer approves or declines with a reason, and a lost operator check never reaches the API', async () => {
  const path = `/v1/admin/application-changes/${changeId}/decision`;
  assert.deepEqual(await review(decide('approve', ''), decided('approved')), { status: 303, location: `${origin}/admin/changes?notice=approved`,
    calls: [{ path, body: { decision: 'approve', reference: 'ticket:123', note: null, expectedRevision: 2 } }] });
  assert.equal((await review(decide('approve', ''), decided('done'))).location, `${origin}/admin/changes?notice=done`);
  assert.deepEqual((await review(decide('decline', 'Wrong company.'), decided('declined'))).calls[0]!.body, { decision: 'decline', reference: 'ticket:123', note: 'Wrong company.', expectedRevision: 2 });
  assert.deepEqual((await review(decide('decline', ' '), decided('declined'))).calls, []);
  assert.equal((await review(decide('approve', ''), () => Response.json({ error: 'independent_reviewer_required' }, { status: 403 }))).location, `${origin}/admin/changes?notice=independent_reviewer_required`);
  // Back to the page, which asks for the second step itself.
  assert.equal((await review(decide('approve', ''), () => Response.json({ error: operatorStepUpError }, { status: 403 }))).location, '/admin/changes');
  assert.deepEqual((await review(decide('approve', ''), decided('approved'), { state: 'forbidden' })).calls, []);
});

test('every refusal the API can give has words of its own', async () => {
  const { readFile } = await import('node:fs/promises');
  const source = await readFile(new URL('../../api/src/application-changes.ts', import.meta.url), 'utf8');
  const codes = [...source.matchAll(/(?:fail|refuse)\(\d+, '([a-z_]+)'\)/g)].map(match => match[1]!);
  assert.ok(codes.length > 15);
  // The form cannot send these, or the page answers them itself.
  const elsewhere = ['invalid_application_change', 'application_not_found'];
  for (const code of new Set(codes)) assert.ok(elsewhere.includes(code) || applicationChangeNotices[code] || changeReviewNotices[code], code);
});
