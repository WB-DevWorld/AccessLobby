import assert from 'node:assert/strict';
import { test } from 'node:test';
import { adminContract, type AdminAccess } from '../lib/admin-model';
import { operatorLoginReturn } from '../lib/auth-return';
import { aiDescriptionNote, aiHealth, aiQueryString, dollars, handleAiChange, handleAiRetry, parseAiPageQuery, parseAiView, type AiView } from '../lib/platform-ai';

const id = '18b72d01-8ac8-4afe-b75b-779c2ec09745', origin = 'https://accesslobby.example.test', at = '2026-12-23T00:00:00.000Z';
const access = (manageRegistration: boolean): AdminAccess => ({ contract: adminContract, roles: [manageRegistration ? 'platform_admin' : 'support_reader'], capabilities: { read: true, reviewApplications: false,
  managePeople: false, activateApplications: false, manageRoles: manageRegistration, manageGovernanceRoles: false, manageRegistration } });
const view: AiView = { setting: { enabled: true, monthlyLimitUsd: 20, ceilingUsd: 20, version: '0', reference: null, changedAt: null }, spending: { monthMicros: 1_040_001, reserveMicros: 1_000_000 },
  writer: { state: 'idle', seenAt: at, dailyLimit: 3, startedToday: 1, problem: null, problemAt: null }, counts: { waiting: 1, writing: 0, written: 0, failed: 0 },
  descriptions: [{ applicationId: id, name: 'Lunch', clientId: 'lunch', state: 'waiting', listed: true, origin: null, attempts: 0, reason: null, nextTryAt: at, costMicros: 0 }], nextCursor: null };
const post = (path: string, body: Record<string, string>, from = origin) => new Request(origin + path, { method: 'POST', headers: { origin: from, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body) });
const notice = (response: Response) => new URL(response.headers.get('location')!).searchParams.get('notice');

test('the AI page reads only a complete answer', () => {
  const answer = { contract: adminContract, ...view };
  assert.deepEqual(parseAiView(answer), view);
  for (const bad of [null, { ...answer, contract: 'x' }, { ...answer, setting: { ...view.setting, monthlyLimitUsd: 21 } }, { ...answer, spending: { monthMicros: -1, reserveMicros: 1 } },
    { ...answer, writer: { ...view.writer, state: 'fine' } }, { ...answer, counts: {} }, { ...answer, descriptions: [{ ...view.descriptions[0], state: 'done' }] }, { ...answer, nextCursor: 'x' }]) assert.equal(parseAiView(bad), null);
  assert.deepEqual(parseAiPageQuery({ state: 'failed', after: id }), { state: 'failed', after: id });
  assert.deepEqual(parseAiPageQuery({ state: '' }), { state: null, after: null });
  for (const bad of [{ state: 'done' }, { after: 'x' }, { q: 'x' }, { state: ['failed', 'waiting'] }]) assert.equal(parseAiPageQuery(bad), null);
  assert.equal(aiQueryString({ state: 'failed', after: id }), `?state=failed&after=${id}`);
  assert.equal(aiQueryString({ state: null }), '');
  assert.equal(operatorLoginReturn('/admin/ai'), '/admin/ai');
});

test('each state of AI reads differently, and spending is never rounded down', () => {
  assert.deepEqual([dollars(0), dollars(1), dollars(1_040_001), dollars(20_000_000)], ['$0.00', '$0.01', '$1.05', '$20.00']);
  const states = ['not_running', 'not_set_up', 'key_not_usable', 'switched_off', 'month_limit', 'limited', 'idle', 'writing'] as const;
  const health = (writer: Partial<AiView['writer']>, enabled = true) => aiHealth({ ...view, setting: { ...view.setting, enabled }, writer: { ...view.writer, ...writer } });
  assert.equal(new Set(states.map(state => health({ state }).label)).size, states.length);
  assert.equal(health({ state: 'not_running' }, false).label, 'Off');
  assert.match(health({ problem: 'provider_no_credit' }).detail, /no credit left/);
  assert.equal(health({ state: 'month_limit', problem: 'provider_overloaded' }).label, 'Monthly limit reached');
  const row = view.descriptions[0]!;
  assert.equal(aiDescriptionNote(row), 'In the queue.');
  assert.equal(aiDescriptionNote({ ...row, listed: false }), 'Waits until the owner lists the app again.');
  assert.equal(aiDescriptionNote({ ...row, reason: 'unfinished', attempts: 1 }), 'The answer was cut off. Tried 1 of 3 times.');
  assert.match(aiDescriptionNote({ ...row, state: 'failed', reason: 'not_enough_sources' }), /could be confirmed/);
});

test('the AI switch and limit forward one exact change and report only what was saved', async () => {
  const form = { enabled: 'false', monthlyLimitUsd: '5', reference: 'ai-off-001', expectedVersion: '0' }, writes: unknown[] = [];
  const saved = (enabled: boolean, monthlyLimitUsd = 5, changed = true) => Response.json({ contract: adminContract, changed, setting: { ...view.setting, enabled, monthlyLimitUsd, version: '1', reference: form.reference, changedAt: at } });
  const send = (body: Record<string, string>, reply: () => Response, manage = true, from = origin) => handleAiChange(post('/admin/ai/action', body, from), origin,
    { getAccess: async () => ({ state: 'ready', access: access(manage) }), api: async (path, init) => { writes.push({ path, init }); return reply(); } });
  assert.equal(notice(await send(form, () => saved(false))), 'saved');
  assert.deepEqual(writes, [{ path: '/v1/admin/ai', init: { method: 'POST', body: { enabled: false, monthlyLimitUsd: 5, reference: 'ai-off-001', expectedVersion: '0' } } }]);
  assert.equal(notice(await send(form, () => saved(false, 5, false))), 'unchanged');
  assert.equal(notice(await send(form, () => saved(true))), 'unavailable', 'a different saved choice is not success');
  assert.equal(notice(await send(form, () => saved(false, 20))), 'unavailable');
  assert.equal(notice(await send(form, () => Response.json({ error: 'stale_ai_change' }, { status: 409 }))), 'stale_ai_change');
  assert.equal(notice(await send(form, () => Response.json({ error: 'operator_step_up_required' }, { status: 403 }))), 'operator_step_up_required');
  const before = writes.length;
  for (const body of [{ ...form, enabled: 'maybe' }, { ...form, monthlyLimitUsd: '0' }, { ...form, monthlyLimitUsd: '2.5' }, { ...form, extra: 'x' }]) assert.equal((await send(body, () => saved(false))).status, 400);
  assert.equal((await send(form, () => saved(false), false)).status, 403);
  assert.equal((await send(form, () => saved(false), true, 'https://elsewhere.example')).status, 403);
  assert.equal(writes.length, before);
});

test('trying a failed text again names one app', async () => {
  const paths: string[] = [];
  const send = (body: Record<string, string>, reply: () => Response, manage = true) => handleAiRetry(post('/admin/ai/retry', body), origin,
    { getAccess: async () => ({ state: 'ready', access: access(manage) }), api: async path => { paths.push(path); return reply(); } });
  const done = (applicationId = id, changed = true) => Response.json({ contract: adminContract, applicationId, changed });
  assert.equal(notice(await send({ applicationId: id }, () => done())), 'retried');
  assert.equal(notice(await send({ applicationId: id }, () => done(id, false))), 'unchanged');
  assert.equal(notice(await send({ applicationId: id }, () => done('other'))), 'unavailable');
  assert.equal(notice(await send({ applicationId: id }, () => Response.json({ error: 'description_not_failed' }, { status: 409 }))), 'description_not_failed');
  assert.deepEqual([...new Set(paths)], [`/v1/admin/ai/descriptions/${id}/retry`]);
  const before = paths.length;
  assert.deepEqual([(await send({ applicationId: 'x' }, () => done())).status, (await send({ applicationId: id }, () => done(), false)).status, paths.length], [400, 403, before]);
});
