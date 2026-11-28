import assert from 'node:assert/strict';
import test from 'node:test';
import { handleAdminReview } from '../lib/admin-action';
import { handlePersonStatusChange } from '../lib/person-controls-action';
import { handleSessionEnd } from '../lib/session-inspection-action';
import { handleApplicationSuspension } from '../lib/application-suspension-action';
import { handleApplicationLaunch } from '../lib/application-launch';
import { handleActivationAction } from '../lib/activation-action';
import { handleAuditExport } from '../lib/audit-tools';
import { adminContract, type AdminAccess } from '../lib/admin-model';
import { operatorLoginReturn } from '../lib/auth-return';
import { needsOperatorVerification, operatorStepUpDenied, operatorStepUpRedirect, type OperatorDeniedState } from '../lib/operator-step-up-remedy';

const origin = 'https://accesslobby.example.test', id = '18b72d01-8ac8-4afe-b75b-779c2ec09745';
const hash = 'a'.repeat(64);
const access: AdminAccess = { contract: adminContract,
  roles: ['support_reader', 'application_reviewer', 'identity_operator', 'application_operator'],
  capabilities: { read: true, reviewApplications: true, managePeople: true, activateApplications: true } };
type Access = { state: 'ready'; access: AdminAccess } | OperatorDeniedState;
type Dependencies = { getAccess: () => Promise<Access>; api: (path: string, init?: { method: string; body: object }) => Promise<Response> };
type Fixture = { name: string; route: string; fields?: Record<string, string>; early: string; late: string;
  run: (request: Request, dependencies: Dependencies) => Promise<Response> };
const fixtures: Fixture[] = [
  { name: 'review', route: '/admin/action', fields: { intent: 'review', applicationId: id, decision: 'approved', reference: 'review-1234', configurationHash: hash },
    early: '/admin/applications', late: `/admin/applications/${id}`, run: (request, deps) => handleAdminReview(request, origin, deps) },
  { name: 'person status', route: '/admin/people/action', fields: { intent: 'change-status', personId: id, status: 'suspended', reference: 'status-1234', expectedVersion: '0' },
    early: '/admin/people', late: `/admin/people/${id}`, run: (request, deps) => handlePersonStatusChange(request, origin, deps) },
  { name: 'recorded session end', route: `/admin/people/${id}/sessions/action`, fields: { intent: 'end-association', handle: id, expectedState: hash, reference: 'session-1234' },
    early: `/admin/people/${id}/sessions`, late: `/admin/people/${id}/sessions`, run: (request, deps) => handleSessionEnd(request, origin, id, deps) },
  { name: 'application suspension', route: `/admin/applications/${id}/suspension/action`, fields: { intent: 'suspend', expectedStatus: 'active', expectedVersion: '0', confirmationClientId: 'owned-fixture', reference: 'suspend-1234' },
    early: `/admin/applications/${id}/suspension`, late: `/admin/applications/${id}/suspension`, run: (request, deps) => handleApplicationSuspension(request, origin, id, deps) },
  { name: 'application launch', route: `/admin/applications/${id}/launch/action`, fields: { launchUrl: 'https://launch.example.test/account', expectedVersion: hash, reference: 'launch-1234' },
    early: `/admin/applications/${id}/launch`, late: `/admin/applications/${id}/launch`, run: (request, deps) => handleApplicationLaunch(request, origin, id, deps) },
  { name: 'activation queue', route: '/admin/activations/action', fields: { intent: 'queue', applicationId: id, configurationHash: hash, reviewReference: 'review-1234' },
    early: '/admin/activations', late: `/admin/applications/${id}`, run: (request, deps) => handleActivationAction(request, origin, deps) },
  { name: 'activation retry', route: '/admin/activations/action', fields: { intent: 'retry', jobId: id, expectedAttempt: '1' },
    early: '/admin/activations', late: `/admin/activations/${id}`, run: (request, deps) => handleActivationAction(request, origin, deps) },
  { name: 'audit export', route: '/admin/audit/export?reference=private-test&after=12', early: '/admin/audit', late: '/admin/audit',
    run: (request, deps) => handleAuditExport(request, deps) },
];
function request(fixture: Fixture, requestOrigin = origin) {
  return new Request(origin + fixture.route, { method: fixture.fields ? 'POST' : 'GET', headers: {
    origin: requestOrigin, ...(fixture.fields ? { 'content-type': 'application/x-www-form-urlencoded' } : {}) },
  ...(fixture.fields ? { body: new URLSearchParams(fixture.fields) } : {}) });
}
function manualPage(response: Response, target: string) {
  assert.equal(response.status, 303); assert.equal(response.headers.get('location'), target);
  assert.equal(operatorLoginReturn(target), target);
  assert.equal(new URL(target, origin).search, ''); assert.equal(new URL(target, origin).hash, '');
  assert(!target.startsWith('/auth/')); assert(!target.endsWith('/action')); assert(!target.endsWith('/export'));
  assert.match(response.headers.get('cache-control')!, /private, no-store/);
  assert.equal(response.headers.get('set-cookie'), null); assert.equal(response.headers.get('content-disposition'), null);
}

test('step-up remedy recognizes exact failures and redirects only to a supported manual GET page', () => {
  assert.equal(needsOperatorVerification({ state: 'forbidden', reason: 'operator-step-up-required' }), true);
  assert.equal(needsOperatorVerification({ state: 'signed-out', reason: 'operator-step-up-required' }), false);
  assert.equal(needsOperatorVerification({ state: 'forbidden', reason: 'operator_step_up_required' }), false);
  assert.equal(operatorStepUpDenied(403, { error: 'operator_step_up_required' }), true);
  for (const [status, body] of [[401, { error: 'operator_step_up_required' }], [503, { error: 'operator_step_up_required' }],
    [403, { error: 'operator_access_denied' }], [403, { error: ['operator_step_up_required'] }], [403, null], [403, []]] as const) {
    assert.equal(operatorStepUpDenied(status, body), false);
  }
  for (const unsafe of ['https://attacker.example/admin', '//attacker.example', '/auth/login?intent=operator', '/admin/action',
    '/admin/audit/export', '/admin/people?next=secret', '/admin#secret', '/admin/../account']) manualPage(operatorStepUpRedirect(unsafe), '/admin');
});

test('all stale operator actions return to manual verification before consuming form data or calling a write', async t => {
  for (const fixture of fixtures) await t.test(fixture.name, async () => {
    let reads = 0, calls = 0;
    const input = request(fixture);
    const response = await fixture.run(input, {
      getAccess: async () => { reads++; return { state: 'forbidden', reason: 'operator-step-up-required' }; },
      api: async () => { calls++; throw new Error('A denied action must not call the API'); },
    });
    manualPage(response, fixture.early); assert.equal(reads, 1); assert.equal(calls, 0); assert.equal(input.bodyUsed, false);
    assert.equal(await response.text(), '');
  });
});

test('a step-up denial after form validation returns once without a success notice, automatic login or mutation retry', async t => {
  for (const fixture of fixtures) await t.test(fixture.name, async () => {
    let calls = 0;
    const response = await fixture.run(request(fixture), {
      getAccess: async () => ({ state: 'ready', access }),
      api: async () => { calls++; return Response.json({ error: 'operator_step_up_required', requestId: 'private-upstream-value' }, { status: 403 }); },
    });
    manualPage(response, fixture.late); assert.equal(calls, 1); assert.equal(await response.text(), '');
  });
});

test('ordinary denial, unavailable dependencies and action origin protections remain independent of step-up', async t => {
  for (const fixture of fixtures) await t.test(fixture.name, async () => {
    let calls = 0, accessReads = 0;
    const api = async () => { calls++; return Response.json({ error: 'operator_access_denied' }, { status: 403 }); };
    for (const state of ['forbidden', 'unavailable'] as const) {
      const denied = await fixture.run(request(fixture), { getAccess: async () => ({ state }), api });
      assert.equal(denied.status, state === 'forbidden' ? 403 : 503); assert.equal(denied.headers.get('location'), null);
    }
    assert.equal(calls, 0);
    const ordinary = await fixture.run(request(fixture), { getAccess: async () => ({ state: 'ready', access }), api });
    assert.equal(ordinary.status, 403); assert.equal(ordinary.headers.get('location'), null); assert.equal(calls, 1);
    if (fixture.fields) {
      const csrf = await fixture.run(request(fixture, 'https://attacker.example'), { getAccess: async () => { accessReads++; return { state: 'forbidden', reason: 'operator-step-up-required' }; }, api });
      assert.equal(csrf.status, 403); assert.equal(csrf.headers.get('location'), null); assert.equal(accessReads, 0); assert.equal(calls, 1);
    }
  });
});
