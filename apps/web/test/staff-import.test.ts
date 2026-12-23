import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AdminAccess } from '../lib/admin-model';
import { accountLoginDestination, accountLoginReturn, operatorLoginReturn } from '../lib/auth-return';
import type { CurrentIdentityResult } from '../lib/current-identity-model';
import { parseInvitationLink } from '../lib/invitation-links';
import { parseOrganizationOverview } from '../lib/organization-workspace';
import { canInviteAgain, handleAdminStaffImport, handleStaffImportAction, loadStaffImport, parseAdminStaffImport, parseStaffImport, staffImportHref,
  staffImportQuery } from '../lib/staff-import';

const origin = 'https://accesslobby.example.test', org = '11111111-1111-4111-8111-111111111111', person = '22222222-2222-4222-8222-222222222222',
  target = '33333333-3333-4333-8333-333333333333', when = '2026-12-22T10:00:00.000Z', secret = `alsi_${'k'.repeat(43)}`;
const contract = 'accesslobby.staff-import.v0.1';
const counts = { waiting: 1, expired: 0, declined: 0, withdrawn: 0, member: 0, left: 0, stopped: 0 };
const overview = (patch = {}, row = {}, key = {}) => ({ contract, organizationId: org, address: 'https://api.example.test/scim/v2', domains: ['company.test'], maxKeys: 2, counts,
  keys: [{ id: target, createdBy: person, createdAt: when, expiresAt: when, lastUsedAt: null, canInvite: true, ...key }],
  people: [{ id: target, email: 'ada@company.test', state: 'waiting', updatedAt: when, memberPersonId: null, ...row }], nextCursor: null, ...patch });
const post = (path: string, body: Record<string, string>, extra: Record<string, string> = {}) => new Request(origin + path, { method: 'POST',
  headers: { origin, 'content-type': 'application/x-www-form-urlencoded', ...extra }, body: new URLSearchParams(body) });

test('only a complete answer for this organization is shown', () => {
  assert.equal(parseStaffImport(overview(), org)?.people[0]?.email, 'ada@company.test');
  for (const value of [null, overview({ organizationId: person }), overview({ contract: 'x' }), overview({ address: 'javascript:alert(1)' }), overview({ domains: ['<b>'] }),
    overview({ counts: {} }), overview({ nextCursor: 'x' }), overview({}, { state: 'gone' }), overview({}, { updatedAt: 'x' }), overview({}, {}, { canInvite: 1 }),
    overview({ people: Array(26).fill(overview().people[0]) })]) assert.equal(parseStaffImport(value, org), null);
  assert.deepEqual(['waiting', 'expired', 'declined', 'withdrawn', 'member', 'left', 'stopped'].filter(state => canInviteAgain(state as 'left')), ['expired', 'declined', 'withdrawn', 'left']);
});

test('filters, links and sign-in returns are a closed set', async () => {
  assert.deepEqual(staffImportQuery({ state: 'left', after: target, notice: 'invited' }), { query: { state: 'left', after: target }, shown: { notice: 'invited' } });
  for (const value of [{ state: 'gone' }, { after: 'x' }, { email: 'a@b.test' }, { state: ['left', 'member'] }]) assert.equal(staffImportQuery(value), null);
  assert.equal(staffImportHref(org, { state: 'left' }), `/organizations/${org}/staff-import?state=left`);
  assert.equal(accountLoginReturn(`/organizations/${org}/staff-import`), `/organizations/${org}/staff-import`);
  assert.equal(accountLoginDestination(`/organizations/${org}/staff-import`), 'the organization’s staff import');
  assert.equal(operatorLoginReturn(`/admin/organizations/${org}/staff-import`), `/admin/organizations/${org}/staff-import`);
  for (const path of [`/apps/manage/${org}/staff-import`, `/organizations/${org}/grants`, `/organizations/${org}/staff-import/action`]) assert.equal(accountLoginReturn(path), null);
  assert.equal(operatorLoginReturn(`/admin/people/${org}/staff-import`), null);
  for (const [status, state] of [[401, 'signed-out'], [403, 'forbidden'], [404, 'off'], [503, 'unavailable']] as const) {
    assert.equal((await loadStaffImport(org, {}, async () => Response.json({}, { status }))).state, state);
  }
});

test('the page link and the invitation note appear only when the API says so', () => {
  const value = (viewerRole: string, extra = {}) => ({ contract: 'accesslobby.organization-overview.v0.1', person: { id: person }, organization: { id: org, name: 'Company' }, viewerRole, ...extra });
  assert.equal(parseOrganizationOverview(value('owner', { staffImport: true }), org, person)?.staffImport, true);
  assert.equal(parseOrganizationOverview(value('owner'), org, person)?.staffImport, false);
  assert.equal(parseOrganizationOverview(value('administrator', { staffImport: true }), org, person)?.staffImport, false);
  const invitation = { id: target, organizationId: org, organizationName: 'Company', role: 'member', status: 'pending', expiresAt: when, decidedAt: null };
  const link = (extra = {}) => parseInvitationLink({ contract: 'accesslobby.invitation-link.v0.1', invitation: { ...invitation, ...extra }, canRespond: true }, target);
  assert.equal(link({ staffImport: true })?.invitation.staffImport, true); assert.equal(link()?.invitation.staffImport, undefined);
});

test('a new key is only in the answer to its own request', async () => {
  const identity: CurrentIdentityResult = { state: 'ready', person: { id: person, status: 'active' } };
  const calls: { path: string; method: string }[] = [];
  const run = (body: Record<string, string>, reply: () => Response, headers = {}, who: CurrentIdentityResult = identity) =>
    handleStaffImportAction(post(`/organizations/${org}/staff-import/action`, body, headers), origin, org,
      { getIdentity: async () => who, api: async (path, init) => { calls.push({ path, method: init.method }); return reply(); } });
  const made = () => Response.json({ contract, organizationId: org, id: target, key: secret, expiresAt: when }, { status: 201 });
  const script = await run({ intent: 'create-key' }, made, { accept: 'application/json' });
  assert.deepEqual(await script.json(), { key: secret, expiresAt: when }); assert.match(script.headers.get('cache-control')!, /no-store/);
  const plain = await run({ intent: 'create-key' }, made);
  assert.equal(plain.status, 200); assert.equal(plain.headers.get('location'), null); assert.match(await plain.text(), new RegExp(secret)); assert.match(plain.headers.get('cache-control')!, /no-store/);
  const odd = await run({ intent: 'create-key' }, () => Response.json({ contract, organizationId: org, id: target, key: '<script>', expiresAt: when }));
  assert.equal(odd.headers.get('location'), `${origin}/organizations/${org}/staff-import?error=action_unconfirmed`);
  const ended = await run({ intent: 'end-key', keyId: target }, () => Response.json({ contract, organizationId: org, id: target, ended: true }));
  assert.equal(ended.headers.get('location'), `${origin}/organizations/${org}/staff-import?notice=key_ended`);
  const invited = await run({ intent: 'invite', staffId: target }, () => Response.json({ error: 'staff_person_changed' }, { status: 409 }));
  assert.equal(invited.headers.get('location'), `${origin}/organizations/${org}/staff-import?error=staff_person_changed`);
  assert.deepEqual(calls.slice(-2), [{ path: `/v1/organizations/${org}/staff-import/keys/${target}`, method: 'DELETE' }, { path: `/v1/organizations/${org}/staff-import/people/${target}/invite`, method: 'POST' }]);
  assert.deepEqual(await (await run({ intent: 'create-key' }, () => Response.json({ error: 'staff_key_limit' }, { status: 409 }), { accept: 'application/json' })).json(), { error: 'staff_key_limit' });
  const before = calls.length;
  assert.equal((await run({ intent: 'create-key' }, made, { origin: 'https://other.test' })).status, 403);
  for (const body of [{ intent: 'x' }, { intent: 'create-key', keyId: target }, { intent: 'end-key', keyId: '../x' }, { intent: 'invite' }] as Record<string, string>[]) assert.equal((await run(body, made)).status, 400);
  assert.equal((await run({ intent: 'create-key' }, made, { accept: 'application/json' }, { state: 'signed-out' })).status, 401);
  assert.match((await run({ intent: 'create-key' }, made, {}, { state: 'signed-out' })).headers.get('location')!, /action_not_saved/);
  assert.equal(calls.length, before, 'refused forms send nothing');
});

test('the operator switch needs the identity role, a reference and the current version', async () => {
  const detail = (patch = {}) => ({ contract: 'accesslobby.admin-staff-import.v0.1', organizationId: org, available: true, status: 'on', domains: ['company.test'], version: '1',
    changedAt: when, changedBy: person, reference: 'TEST-1', canManage: true, liveKeys: 0, people: 0, ...patch });
  assert.equal(parseAdminStaffImport(detail(), org)?.status, 'on');
  for (const patch of [{ version: '0' }, { domains: [] }, { status: 'paused' }, { organizationId: person }, { reference: 'a b' }, { canManage: 'yes' }]) assert.equal(parseAdminStaffImport(detail(patch), org), null);
  const bodies: object[] = [];
  const run = (body: Record<string, string>, reply = () => Response.json(detail()), managePeople = true) => handleAdminStaffImport(
    post(`/admin/organizations/${org}/staff-import/action`, body), origin, org, {
      getAccess: async () => ({ state: 'ready', access: { roles: [], capabilities: { read: true, managePeople } } as unknown as AdminAccess }),
      api: async (_path, init) => { bodies.push(init.body); return reply(); } });
  const on = { status: 'on', expectedVersion: '0', reference: ' TEST-1 ', domains: 'company.test\r\n b.test,' };
  assert.equal((await run(on)).headers.get('location'), `${origin}/admin/organizations/${org}/staff-import?notice=on`);
  assert.deepEqual(bodies, [{ status: 'on', expectedVersion: '0', reference: 'TEST-1', domains: ['company.test', 'b.test'] }]);
  assert.match((await run({ status: 'off', expectedVersion: '1', reference: 'TEST-2' })).headers.get('location')!, /notice=unavailable$/, 'an answer that does not match the request is not success');
  assert.match((await run(on, () => Response.json({ error: 'stale_staff_import_change' }, { status: 409 }))).headers.get('location')!, /notice=stale_staff_import_change$/);
  const before = bodies.length;
  assert.match((await run({ ...on, reference: 'a b' })).headers.get('location')!, /notice=invalid_staff_import_change$/);
  assert.equal((await run(on, undefined, false)).status, 403);
  assert.equal((await run({ status: 'off', expectedVersion: '1', reference: 'TEST-2', domains: 'x.test' })).status, 400);
  assert.equal(bodies.length, before);
});
