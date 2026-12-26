import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { businessCategoryInput, handleOrganizationCreateAction, handleOrganizationProfileAction, organizationTypeOptions,
  parseOrganizationProfile, typeStatusLabels } from '../lib/organization-profile';
import { contextError } from '../lib/context-errors';
import type { CurrentIdentityResult } from '../lib/current-identity-model';

const origin = 'https://accesslobby.example.test', org = '11111111-1111-4111-8111-111111111111',
  person = '22222222-2222-4222-8222-222222222222';
const identity: CurrentIdentityResult = { state: 'ready', person: { id: person, status: 'active' } };
const form = (path: string, fields: Record<string, string> | URLSearchParams, sourceOrigin = origin, contentType = 'application/x-www-form-urlencoded') =>
  new Request(origin + path, { method: 'POST', headers: { origin: sourceOrigin, 'content-type': contentType },
    body: fields instanceof URLSearchParams ? fields : new URLSearchParams(fields) });
const location = (response: Response) => new URL(response.headers.get('location')!);
type Call = { path: string; init?: { method?: string; body?: object } };

test('the ten organisation types have stable codes, plain labels and hints; only verified says Verified', () => {
  assert.deepEqual(organizationTypeOptions.map(option => option.code), ['business', 'sole_proprietor', 'nonprofit', 'educational_institution',
    'association', 'cooperative', 'community_organization', 'government_institution', 'project_organization', 'informal_group']);
  assert(organizationTypeOptions.every(option => option.label.length > 3 && option.hint.length > 10));
  assert.deepEqual(Object.entries(typeStatusLabels).filter(([, label]) => /verified/i.test(label) && !/not|pending/i.test(label)), [['verified', 'Verified']]);
  const source = readFileSync(new URL('../components/organization-profile.tsx', import.meta.url), 'utf8');
  assert(!/>\s*Verified\s*</.test(source), 'The component must not hard-code a Verified badge');
  assert.equal(businessCategoryInput('  Salon '), 'Salon');
  assert.equal(businessCategoryInput('   '), null);
  for (const bad of ['x', 'a'.repeat(81), 'Line\nbreak', 'Bidi' + String.fromCodePoint(0x202e) + 'text', 'C1' + String.fromCodePoint(0x85)]) {
    assert.equal(businessCategoryInput(bad), undefined, JSON.stringify(bad));
  }
  assert.deepEqual(parseOrganizationProfile({ organizationType: null, typeStatus: 'self_described', businessCategory: null }),
    { organizationType: null, typeStatus: 'self_described', businessCategory: null });
  for (const bad of [{}, { organizationType: 'supplier', typeStatus: 'self_described', businessCategory: null },
    { organizationType: null, typeStatus: 'verified', businessCategory: null }, { organizationType: 'business', typeStatus: 'self_described' }]) {
    assert.equal(parseOrganizationProfile(bad), null);
  }
});

test('create sends only supplied optional fields and confirms the stored record before redirecting', async () => {
  const calls: Call[] = [];
  const api = async (path: string, init?: Call['init']) => { calls.push({ path, init }); const body = init!.body as Record<string, unknown>;
    return Response.json({ id: org, name: body.name, role: 'owner', organizationType: body.organizationType ?? null,
      typeStatus: 'self_described', businessCategory: body.businessCategory ?? null }, { status: 201 }); };
  const typed = await handleOrganizationCreateAction(form('/organizations/create/action',
    { name: ' Corner salon ', organizationType: 'sole_proprietor', businessCategory: ' Salon ' }), origin, { getIdentity: async () => identity, api });
  assert.equal(typed.status, 303); assert.equal(typed.headers.get('location'), `${origin}/organizations/${org}?notice=created`);
  assert.equal(typed.headers.get('cache-control'), 'private, no-store, max-age=0');
  assert.deepEqual(calls[0], { path: '/v1/organizations', init: { method: 'POST',
    body: { name: 'Corner salon', organizationType: 'sole_proprietor', businessCategory: 'Salon' } } });
  const plain = await handleOrganizationCreateAction(form('/organizations/create/action', { name: 'Book club', organizationType: '', businessCategory: '' }),
    origin, { getIdentity: async () => identity, api });
  assert.equal(plain.status, 303); assert.deepEqual(calls[1]!.init!.body, { name: 'Book club' });
  // A name-only reply from an API without types confirms a name-only request, never a typed one.
  const legacy = async () => Response.json({ id: org, name: 'Book club', role: 'owner' }, { status: 201 });
  assert.equal(location(await handleOrganizationCreateAction(form('/organizations/create/action', { name: 'Book club', organizationType: '', businessCategory: '' }),
    origin, { getIdentity: async () => identity, api: legacy })).searchParams.get('notice'), 'created');
  assert.equal(location(await handleOrganizationCreateAction(form('/organizations/create/action', { name: 'Book club', organizationType: 'business', businessCategory: '' }),
    origin, { getIdentity: async () => identity, api: legacy })).searchParams.get('error'), 'action_unconfirmed');
  const refusal = await handleOrganizationCreateAction(form('/organizations/create/action', { name: 'Shop', organizationType: 'business', businessCategory: '' }),
    origin, { getIdentity: async () => identity, api: async () => Response.json({ error: 'invalid_organization_type' }, { status: 400 }) });
  assert.equal(location(refusal).pathname, '/contexts'); assert.equal(location(refusal).searchParams.get('error'), 'invalid_organization_type');
});

test('create rejects hostile, oversized and invalid forms without calling the API', async () => {
  let calls = 0;
  const dependencies = { getIdentity: async () => identity, api: async () => { calls++; return Response.json({}); } };
  const valid = { name: 'Shop', organizationType: '', businessCategory: '' };
  assert.equal((await handleOrganizationCreateAction(form('/organizations/create/action', valid, 'https://attacker.invalid'), origin, dependencies)).status, 403);
  assert.equal((await handleOrganizationCreateAction(form('/organizations/create/action', valid, origin, 'text/plain'), origin, dependencies)).status, 400);
  assert.equal((await handleOrganizationCreateAction(new Request(origin + '/x', { method: 'GET' }), origin, dependencies)).status, 405);
  for (const fields of [{ name: 'Shop' }, { ...valid, typeStatus: 'verified' }, { ...valid, intent: 'create' }, { ...valid, businessCategory: 'x'.repeat(5000) }]) {
    assert.equal((await handleOrganizationCreateAction(form('/organizations/create/action', fields), origin, dependencies)).status, 400, JSON.stringify(fields).slice(0, 80));
  }
  const duplicate = new URLSearchParams(valid); duplicate.append('organizationType', 'business');
  assert.equal((await handleOrganizationCreateAction(form('/organizations/create/action', duplicate), origin, dependencies)).status, 400);
  for (const [fields, code] of [[{ ...valid, name: 'x' }, 'invalid_organization_name'], [{ ...valid, organizationType: 'supplier' }, 'invalid_organization_type'],
    [{ ...valid, organizationType: 'family' }, 'invalid_organization_type'], [{ ...valid, businessCategory: 'x' }, 'invalid_business_category']] as const) {
    assert.equal(location(await handleOrganizationCreateAction(form('/organizations/create/action', fields), origin, dependencies)).searchParams.get('error'), code);
  }
  assert.equal(calls, 0);
  const signedOut = await handleOrganizationCreateAction(form('/organizations/create/action', valid), origin,
    { getIdentity: async () => ({ state: 'signed-out' }), api: dependencies.api });
  assert.equal(location(signedOut).pathname, '/'); assert.equal(location(signedOut).searchParams.get('notice'), 'action_not_saved'); assert.equal(calls, 0);
});

test('owner profile change sends an exact PATCH and redirects to a fresh read of the stored values', async () => {
  const calls: Call[] = [];
  const saved = (body: Record<string, unknown>) => Response.json({ organizationId: org, ...body, typeStatus: 'self_described', changed: true });
  const result = await handleOrganizationProfileAction(form(`/organizations/${org}/profile/action`, { organizationType: 'cooperative', businessCategory: ' Cocoa farming ' }),
    origin, org.toUpperCase(), { getIdentity: async () => identity, api: async (path, init) => { calls.push({ path, init }); return saved(init!.body as Record<string, unknown>); } });
  assert.equal(result.headers.get('location'), `${origin}/organizations/${org}?section=settings&notice=profile`);
  assert.deepEqual(calls, [{ path: `/v1/organizations/${org}/profile`, init: { method: 'PATCH', body: { organizationType: 'cooperative', businessCategory: 'Cocoa farming' } } }] as Call[]);
  const cleared = await handleOrganizationProfileAction(form(`/organizations/${org}/profile/action`, { organizationType: '', businessCategory: '' }),
    origin, org, { getIdentity: async () => identity, api: async (path, init) => { calls.push({ path, init }); return saved(init!.body as Record<string, unknown>); } });
  assert.equal(location(cleared).searchParams.get('notice'), 'profile');
  assert.deepEqual(calls[1]!.init!.body, { organizationType: null, businessCategory: null });
  // The values the page showed travel with the change, and a conflict is named without claiming a save.
  const seen = { organizationType: 'nonprofit', businessCategory: '', expectedType: '', expectedCategory: 'Salon' };
  await handleOrganizationProfileAction(form(`/organizations/${org}/profile/action`, seen),
    origin, org, { getIdentity: async () => identity, api: async (path, init) => { calls.push({ path, init }); return saved(init!.body as Record<string, unknown>); } });
  assert.deepEqual(calls[2]!.init!.body, { organizationType: 'nonprofit', businessCategory: null, expected: { organizationType: null, businessCategory: 'Salon' } });
  const stale = await handleOrganizationProfileAction(form(`/organizations/${org}/profile/action`, seen),
    origin, org, { getIdentity: async () => identity, api: async () => Response.json({ error: 'stale_organization_profile' }, { status: 409 }) });
  assert.equal(location(stale).searchParams.get('error'), 'stale_organization_profile'); assert.equal(location(stale).searchParams.get('notice'), null);
  assert.match(contextError('stale_organization_profile')!, /was not saved/);
  // An administrator or member is refused by the API; the route shows the refusal, never success.
  const denied = await handleOrganizationProfileAction(form(`/organizations/${org}/profile/action`, { organizationType: 'business', businessCategory: '' }),
    origin, org, { getIdentity: async () => identity, api: async () => Response.json({ error: 'membership_permission_denied' }, { status: 403 }) });
  assert.equal(location(denied).searchParams.get('error'), 'membership_permission_denied');
  for (const reply of [{ organizationId: org, organizationType: 'business', typeStatus: 'self_described', businessCategory: 'Other' },
    { organizationId: person, organizationType: 'cooperative', typeStatus: 'self_described', businessCategory: null },
    { organizationId: org, organizationType: 'cooperative', typeStatus: 'trusted', businessCategory: null }, {}]) {
    const uncertain = await handleOrganizationProfileAction(form(`/organizations/${org}/profile/action`, { organizationType: 'cooperative', businessCategory: '' }),
      origin, org, { getIdentity: async () => identity, api: async () => Response.json(reply) });
    assert.equal(location(uncertain).searchParams.get('error'), 'action_unconfirmed', JSON.stringify(reply));
  }
  const expired = await handleOrganizationProfileAction(form(`/organizations/${org}/profile/action`, { organizationType: 'cooperative', businessCategory: '' }),
    origin, org, { getIdentity: async () => identity, api: async () => Response.json({ error: 'session_ended' }, { status: 401 }) });
  assert.equal(location(expired).pathname, '/'); assert.equal(location(expired).searchParams.get('notice'), 'action_not_saved');
  assert.equal(location(expired).searchParams.get('returnTo'), `/organizations/${org}`);
});

test('owner profile route rejects cross-origin, unknown fields, bad ids and invalid values without calling the API', async () => {
  let calls = 0;
  const dependencies = { getIdentity: async () => identity, api: async () => { calls++; return Response.json({}); } };
  const valid = { organizationType: 'business', businessCategory: '' };
  assert.equal((await handleOrganizationProfileAction(form(`/organizations/${org}/profile/action`, valid, 'https://attacker.invalid'), origin, org, dependencies)).status, 403);
  assert.equal((await handleOrganizationProfileAction(form(`/organizations/${org}/profile/action`, valid), origin, '../admin', dependencies)).status, 404);
  for (const fields of [{ organizationType: 'business' }, { ...valid, typeStatus: 'verified' }, { ...valid, name: 'Rename' },
    { ...valid, expectedType: 'business' }, { ...valid, expectedType: 'supplier', expectedCategory: '' }]) {
    assert.equal((await handleOrganizationProfileAction(form(`/organizations/${org}/profile/action`, fields), origin, org, dependencies)).status, 400);
  }
  for (const [fields, code] of [[{ ...valid, organizationType: 'supplier' }, 'invalid_organization_type'],
    [{ ...valid, organizationType: 'Business' }, 'invalid_organization_type'], [{ ...valid, businessCategory: 'a'.repeat(81) }, 'invalid_business_category']] as const) {
    const refused = await handleOrganizationProfileAction(form(`/organizations/${org}/profile/action`, fields), origin, org, dependencies);
    assert.equal(location(refused).pathname, `/organizations/${org}`); assert.equal(location(refused).searchParams.get('error'), code);
  }
  assert.equal((await handleOrganizationProfileAction(form(`/organizations/${org}/profile/action`, valid), origin, org,
    { getIdentity: async () => ({ state: 'restricted' }) as CurrentIdentityResult, api: dependencies.api })).status, 403);
  assert.equal(calls, 0);
});
