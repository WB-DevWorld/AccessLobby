import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AdminAccess } from '../lib/admin-model';
import { activationContract, automationSummary, parseActivationAutomation, parseActivationJobs } from '../lib/activation-model';
import { automationNotices, handleActivationAutomationChange } from '../lib/platform-governance-action';

const origin = 'https://accesslobby.example.test';
const automation = { enabled: true, version: '1', reference: 'default-on', changedBy: null, changedAt: '2026-12-17T17:00:00.000Z',
  worker: { state: 'idle', seenAt: '2026-12-17T17:30:00.000Z', hourlyLimit: 6, runsLastHour: 1 } };
const access = (activate: boolean): AdminAccess => ({ contract: 'accesslobby.admin.v0.1', roles: [activate ? 'application_operator' : 'support_reader'],
  capabilities: { read: true, reviewApplications: false, managePeople: false, activateApplications: activate } } as AdminAccess);
const form = (fields: Record<string, string>) => new Request(`${origin}/admin/activations/automation`, { method: 'POST',
  headers: { origin, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields) });
const fields = { intent: 'change-automation', enabled: 'false', reference: 'pause-for-check', expectedVersion: '1' };

test('the queue answer carries a bounded automation view', () => {
  const parsed = parseActivationJobs({ contract: activationContract, jobs: [], nextCursor: null, filters: {}, automation });
  assert.equal(parsed?.automation?.worker.state, 'idle');
  assert.equal(parseActivationJobs({ contract: activationContract, jobs: [], nextCursor: null, filters: {} })?.automation, null);
  for (const bad of [{ ...automation, enabled: 'yes' }, { ...automation, worker: { ...automation.worker, state: 'hacked' } },
    { ...automation, worker: { ...automation.worker, hourlyLimit: 500 } }, { ...automation, version: '-1' }]) {
    assert.equal(parseActivationAutomation(bad), null);
    assert.equal(parseActivationJobs({ contract: activationContract, jobs: [], nextCursor: null, filters: {}, automation: bad }), null);
  }
});

test('every worker state tells the operator what happens next', () => {
  const view = parseActivationAutomation(automation)!;
  assert.equal(automationSummary({ ...view, enabled: false }).label, 'Off');
  for (const state of ['idle', 'running', 'paused', 'limited', 'not_set_up', 'iam_unavailable', 'not_running'] as const) {
    const summary = automationSummary({ ...view, worker: { ...view.worker, state } });
    assert(summary.label.length > 1 && summary.detail.length > 20, state);
  }
  assert.match(automationSummary({ ...view, worker: { ...view.worker, state: 'not_set_up' } }).detail, /ACTIVATION_WORKER_CLIENT_SECRET/);
  assert.equal(automationSummary({ ...view, worker: { ...view.worker, state: 'not_running' } }).label, 'Worker not running');
});

test('only application operators change the switch, from this origin, with exact fields', async () => {
  const calls: Array<{ path: string; body: object }> = [];
  const deps = (activate = true, answer: () => Response = () => Response.json({ contract: activationContract, changed: true, automation })) => ({
    getAccess: async () => ({ state: 'ready' as const, access: access(activate) }),
    api: async (path: string, init: { method: string; body: object }) => { calls.push({ path, body: init.body }); return answer(); } });
  let response = await handleActivationAutomationChange(form(fields), origin, deps());
  assert.equal(response.status, 303);
  assert.equal(new URL(response.headers.get('location')!).search, '?notice=automation_off');
  assert.deepEqual(calls.at(-1), { path: '/v1/admin/activation-automation', body: { enabled: false, reference: 'pause-for-check', expectedVersion: '1' } });
  assert.equal((await handleActivationAutomationChange(form(fields), origin, deps(false))).status, 403);
  assert.equal((await handleActivationAutomationChange(form({ ...fields, extra: 'x' }), origin, deps())).status, 400);
  assert.equal((await handleActivationAutomationChange(form({ ...fields, enabled: 'maybe' }), origin, deps())).status, 400);
  const foreign = new Request(`${origin}/admin/activations/automation`, { method: 'POST', headers: { origin: 'https://evil.example.test',
    'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields) });
  assert.equal((await handleActivationAutomationChange(foreign, origin, deps())).status, 403);
  response = await handleActivationAutomationChange(form({ ...fields, enabled: 'true' }), origin,
    deps(true, () => Response.json({ error: 'operator_step_up_required' }, { status: 403 })));
  assert.equal(new URL(response.headers.get('location')!).searchParams.get('notice'), 'operator_step_up_required');
  response = await handleActivationAutomationChange(form(fields), origin, deps(true, () => Response.json({ error: 'stale_automation_change' }, { status: 409 })));
  assert.equal(new URL(response.headers.get('location')!).searchParams.get('notice'), 'stale_automation_change');
  for (const key of ['automation_on', 'automation_off', 'operator_step_up_required', 'unavailable']) assert(automationNotices[key]);
});
