import assert from 'node:assert/strict';
import { test } from 'node:test';
import { adminContract, parseAdminAccess, type AdminAccess } from '../lib/admin-model';
import { operatorLoginReturn } from '../lib/auth-return';
import { parseOperatorDirectory } from '../lib/operator-access-directory';
import { assignableRoles, handleDirectoryChange, handleRegistrationChange, handleRoleChange, parseRegistration } from '../lib/platform-governance-action';

const id = '18b72d01-8ac8-4afe-b75b-779c2ec09745', origin = 'https://accesslobby.example.test';
const admin: AdminAccess = { contract: adminContract, roles: ['platform_admin'], capabilities: { read: true, reviewApplications: false,
  managePeople: false, activateApplications: false, manageRoles: true, manageGovernanceRoles: false, manageRegistration: true } };
const reader: AdminAccess = { contract: adminContract, roles: ['support_reader'], capabilities: { read: true, reviewApplications: false,
  managePeople: false, activateApplications: false, manageRoles: false, manageGovernanceRoles: false, manageRegistration: false } };
const post = (path: string, body: Record<string, string> | URLSearchParams, from = origin) => new Request(origin + path, { method: 'POST',
  headers: { origin: from, 'content-type': 'application/x-www-form-urlencoded' }, body: body instanceof URLSearchParams ? body : new URLSearchParams(body) });
const role = { intent: 'change-role', personId: id, operation: 'grant', role: 'application_reviewer', lastDay: '', expectedState: 'a'.repeat(64), reference: 'decision-2026-12-12' };
const signup = { intent: 'change-registration', enabled: 'true', reference: 'decision-2026-12-12', expectedVersion: '0' };

test('access parsing accepts governance roles only with matching capabilities', () => {
  assert.deepEqual(parseAdminAccess(admin)?.roles, ['platform_admin']);
  assert.equal(parseAdminAccess({ ...admin, capabilities: { ...admin.capabilities, manageGovernanceRoles: true } }), null);
  assert.equal(parseAdminAccess({ ...reader, capabilities: { ...reader.capabilities, manageRegistration: true } }), null);
  assert.equal(parseAdminAccess({ ...admin, roles: ['superuser'] }), null);
  // Older API responses without the new keys still parse for capability roles.
  assert.ok(parseAdminAccess({ contract: adminContract, roles: ['support_reader'], capabilities: { read: true, reviewApplications: false } }));
  assert.deepEqual(assignableRoles(admin).includes('platform_owner'), false);
  assert.deepEqual(assignableRoles({ ...admin, roles: ['platform_owner'], capabilities: { ...admin.capabilities, manageGovernanceRoles: true } }).includes('platform_owner'), true);
});

test('the operator directory accepts all six roles and the sign-up page returns after verification', () => {
  const grant = (name: string) => ({ role: name, grantedAt: '2026-12-12T00:00:00Z', revokedAt: null, expiresAt: null, ended: false, grantReference: 'ref-1234', revokeReference: null, effective: true });
  const six = ['support_reader', 'application_reviewer', 'identity_operator', 'application_operator', 'platform_admin', 'platform_owner'].map(grant);
  assert.ok(parseOperatorDirectory({ contract: 'accesslobby.operator-directory.v0.1', operators: [{ personId: id, personStatus: 'active', grants: six }], nextCursor: null }));
  assert.equal(operatorLoginReturn('/admin/registration'), '/admin/registration');
  assert.equal(operatorLoginReturn('/admin/registration/action'), null);
  assert.equal(operatorLoginReturn('/admin/directory'), '/admin/directory');
});

test('role changes refuse foreign origins, readers and extra fields before calling the API', async () => {
  let calls = 0;
  const api = async () => { calls++; return Response.json({}); };
  assert.equal((await handleRoleChange(post('/admin/operators/action', role, 'https://other.example'), origin, { getAccess: async () => ({ state: 'ready', access: admin }), api })).status, 403);
  assert.equal((await handleRoleChange(post('/admin/operators/action', role), origin, { getAccess: async () => ({ state: 'ready', access: reader }), api })).status, 403);
  for (const body of [{ ...role, extra: 'x' }, { ...role, role: 'superuser' }, { ...role, operation: 'delete' }, { ...role, personId: 'abcd' }, { ...role, reference: 'a b' }, { ...role, expectedState: '' },
    { ...role, lastDay: '2027-02-30' }, { ...role, operation: 'revoke', lastDay: '2027-01-05' }]) {
    assert.equal((await handleRoleChange(post('/admin/operators/action', body), origin, { getAccess: async () => ({ state: 'ready', access: admin }), api })).status, 400);
  }
  assert.equal(calls, 0);
});

test('role changes forward exactly one mutation and explain step-up, owner-only and last-owner refusals', async () => {
  const writes: unknown[] = [];
  const ok = await handleRoleChange(post('/admin/operators/action', role), origin, { getAccess: async () => ({ state: 'ready', access: admin }),
    api: async (path, init) => { writes.push({ path, init }); return Response.json({ contract: adminContract, personId: id, role: 'application_reviewer', operation: 'grant', effect: 'grant', changed: true }); } });
  assert.deepEqual(writes, [{ path: `/v1/admin/people/${id}/roles`, init: { method: 'POST', body: { operation: 'grant', role: 'application_reviewer', reference: role.reference, expectedState: role.expectedState } } }]);
  assert.match(ok.headers.get('location')!, /\/admin\/people\/18b72d01-[0-9a-f-]+\/roles\?notice=granted$/);
  for (const [status, code] of [[403, 'operator_step_up_required'], [403, 'platform_owner_required'], [409, 'last_platform_owner'], [403, 'self_role_change_forbidden']] as const) {
    const response = await handleRoleChange(post('/admin/operators/action', role), origin, { getAccess: async () => ({ state: 'ready', access: admin }),
      api: async () => Response.json({ error: code }, { status }) });
    assert.match(response.headers.get('location')!, new RegExp(`notice=${code}`));
  }
  // A moved end date is not announced as a new grant, and a stale preview is shown again with the same choices.
  const answer = async (body: Record<string, string>, reply: object, status = 200) => (await handleRoleChange(post('/admin/operators/action', body), origin,
    { getAccess: async () => ({ state: 'ready', access: admin }), api: async () => Response.json(reply, { status }) })).headers.get('location')!;
  const reply = (effect: string) => ({ contract: adminContract, personId: id, role: 'application_reviewer', operation: 'grant', effect, changed: effect !== 'none' });
  assert.match(await answer({ ...role, lastDay: '2027-01-05' }, reply('change_end')), /notice=end_changed$/);
  assert.match(await answer(role, reply('change_end')), /notice=end_removed$/);
  assert.match(await answer(role, reply('none')), /notice=unchanged$/);
  assert.match(await answer({ ...role, lastDay: '2027-01-05' }, { error: 'stale_role_change' }, 409), /notice=stale_role_change&operation=grant&role=application_reviewer&lastDay=2027-01-05$/);
  const lost = await handleRoleChange(post('/admin/operators/action', role), origin, { getAccess: async () => ({ state: 'ready', access: admin }), api: async () => { throw new Error('lost'); } });
  assert.match(lost.headers.get('location')!, /notice=unavailable/);
});

test('sign-up changes are versioned, bounded and report saved, stale and step-up outcomes', async () => {
  const writes: unknown[] = [];
  const saved = await handleRegistrationChange(post('/admin/registration/action', signup), origin, { getAccess: async () => ({ state: 'ready', access: admin }),
    api: async (path, init) => { writes.push({ path, init }); return Response.json({ contract: adminContract, changed: true, registration: {} }); } });
  assert.deepEqual(writes, [{ path: '/v1/admin/registration', init: { method: 'POST', body: { enabled: true, reference: signup.reference, expectedVersion: '0' } } }]);
  assert.equal(saved.headers.get('location'), `${origin}/admin/registration?notice=saved`);
  for (const [status, code] of [[409, 'stale_registration_change'], [403, 'operator_step_up_required']] as const) {
    const response = await handleRegistrationChange(post('/admin/registration/action', signup), origin, { getAccess: async () => ({ state: 'ready', access: admin }),
      api: async () => Response.json({ error: code }, { status }) });
    assert.equal(response.headers.get('location'), `${origin}/admin/registration?notice=${code}`);
  }
  let calls = 0;
  for (const body of [{ ...signup, enabled: 'maybe' }, { ...signup, expectedVersion: '-1' }, { ...signup, role: 'platform_owner' }]) {
    assert.equal((await handleRegistrationChange(post('/admin/registration/action', body), origin, { getAccess: async () => ({ state: 'ready', access: admin }), api: async () => { calls++; return Response.json({}); } })).status, 400);
  }
  assert.equal((await handleRegistrationChange(post('/admin/registration/action', signup), origin, { getAccess: async () => ({ state: 'ready', access: reader }), api: async () => { calls++; return Response.json({}); } })).status, 403);
  assert.equal(calls, 0);
});

test('sign-up view parsing keeps saved, applied and unset states distinct', () => {
  assert.deepEqual(parseRegistration({ contract: adminContract, registration: { recorded: false, version: '0', enabled: null, reference: null, changedBy: null, changedAt: null, applied: null } })?.recorded, false);
  const saved = { recorded: true, version: '2', enabled: true, reference: 'open-001', changedBy: id, changedAt: '2026-12-12T00:00:00Z',
    applied: { version: '1', enabled: false, appliedAt: '2026-12-12T00:00:00Z', current: false } };
  assert.equal(parseRegistration({ contract: adminContract, registration: saved })?.applied?.current, false);
  assert.equal(parseRegistration({ contract: adminContract, registration: { ...saved, enabled: 'true' } }), null);
  assert.equal(parseRegistration({ contract: 'other', registration: saved }), null);
});

test('the directory switch forwards one exact change and reports only the choice that was saved', async () => {
  const form = { openToEveryone: 'false', reference: 'close-directory-001', expectedVersion: '0' }, writes: unknown[] = [];
  const saved = (openToEveryone: boolean, changed = true) => Response.json({ contract: adminContract, changed,
    directory: { openToEveryone, version: '1', reference: form.reference, changedAt: '2026-12-22T17:30:00.000Z' } });
  const send = async (body: Record<string, string>, reply: () => Response, access = admin) => handleDirectoryChange(post('/admin/directory/action', body), origin,
    { getAccess: async () => ({ state: 'ready', access }), api: async (path, init) => { writes.push({ path, init }); return reply(); } });
  const notice = (response: Response) => new URL(response.headers.get('location')!).searchParams.get('notice');
  assert.equal(notice(await send(form, () => saved(false))), 'closed');
  assert.deepEqual(writes, [{ path: '/v1/admin/directory', init: { method: 'POST', body: { openToEveryone: false, reference: form.reference, expectedVersion: '0' } } }]);
  assert.equal(notice(await send({ ...form, openToEveryone: 'true' }, () => saved(true))), 'opened');
  assert.equal(notice(await send(form, () => saved(false, false))), 'unchanged');
  assert.equal(notice(await send(form, () => saved(true))), 'unavailable', 'a different saved choice is not success');
  assert.equal(notice(await send(form, () => Response.json({ error: 'stale_directory_change' }, { status: 409 }))), 'stale_directory_change');
  assert.equal(notice(await send(form, () => Response.json({ error: 'operator_step_up_required' }, { status: 403 }))), 'operator_step_up_required');
  const before = writes.length;
  for (const body of [{ ...form, openToEveryone: 'maybe' }, { ...form, expectedVersion: '-1' }, { ...form, extra: 'x' }]) assert.equal((await send(body, () => saved(false))).status, 400);
  assert.equal((await send(form, () => saved(false), reader)).status, 403);
  assert.equal(writes.length, before);
});
