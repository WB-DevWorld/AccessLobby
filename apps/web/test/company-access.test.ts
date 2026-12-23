import assert from 'node:assert/strict';
import { test } from 'node:test';
import { accessRequestsContract, assignmentsContract, companyAppsContract, handleCompanyAppsAction, handleInstallationAccessAction,
  installationsContract, parseAccessRequests, parseCompanyApps, parseInstallationAccess } from '../lib/company-access';
import { accountLoginDestination, accountLoginReturn } from '../lib/auth-return';

const org = '1f2e3d4c-5b6a-4789-8abc-def012345678', inst = '7c0d3b1e-5f43-4d0a-9a49-3a57f1b0c111';
const person = '9b8a7c6d-5e4f-4a3b-9c2d-1e0f9a8b7c6d', term = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
const requestId = '2b3c4d5e-6f70-4a81-9b92-a3b4c5d6e7f8', assignment = '3c4d5e6f-7081-4a92-8ba3-b4c5d6e7f809';
const origin = 'https://accesslobby.example.test';
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
function post(path: string, fields: Record<string, string>, from = origin) {
  return new Request(origin + path, { method: 'POST', headers: { origin: from, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(fields) });
}
const location = (response: Response) => { const url = new URL(response.headers.get('location')!); return url.pathname + url.search; };
const page = { contract: companyAppsContract, organizationId: org, organizationName: 'Company A', viewerRole: 'member', canManage: false,
  installations: [{ id: inst, applicationName: 'Studio', clientId: 'studio', publisherName: 'Publisher', state: 'confirmed' }],
  myAccess: [{ installationId: inst, capability: 'studio.read', sourceKind: 'direct', expiresAt: '2027-01-30T00:00:00Z' }],
  myRequests: [{ id: requestId, installationId: inst, capability: 'studio.write', reason: 'Catalogue', days: 30, state: 'requested', requestedAt: '2026-12-22T00:00:00Z' }],
  myDelegations: [] as unknown[] };

test('page reads are bound to their contract, organization and installation, and never read as empty', () => {
  assert.equal(parseCompanyApps(page, org)?.myAccess[0]?.capability, 'studio.read');
  assert.equal(parseCompanyApps(page, inst), null, 'another organization');
  const { myDelegations: _dropped, ...older } = page;
  assert.equal(parseCompanyApps(older, org), null, 'lending missing is not "none"');
  const lending = { id: assignment, installationId: inst, capability: 'studio.read', direction: 'given', otherPersonId: person,
    startsAt: '2026-12-22T00:00:00Z', endsAt: '2026-12-29T00:00:00Z' };
  assert.equal(parseCompanyApps({ ...page, myDelegations: [lending] }, org)?.myDelegations[0]?.direction, 'given');
  assert.equal(parseCompanyApps({ ...page, myDelegations: [{ ...lending, direction: 'both' }] }, org), null);
  assert.equal(parseCompanyApps({ ...page, contract: 'other' }, org), null);
  assert.equal(parseCompanyApps({ ...page, myAccess: [{ ...page.myAccess[0], installationId: person }] }, org), null, 'access for an unknown app');
  assert.equal(parseCompanyApps({ ...page, myAccess: [{ ...page.myAccess[0], capability: 'admin' }] }, org), null);
  assert.equal(parseCompanyApps({ ...page, canManage: true }, org), null, 'a manager view needs revisions');
  const managed = { ...page, viewerRole: 'owner', canManage: true, installations: [{ ...page.installations[0], revision: '2', workspaceBindingRef: 'workspace/a' },
    { id: person, applicationName: 'Ledger', clientId: 'ledger', publisherName: 'Publisher', state: 'offered', revision: '1', workspaceBindingRef: null, expiresAt: '2027-01-05T00:00:00Z' }] };
  assert.equal(parseCompanyApps(managed, org)?.installations[1]?.state, 'offered');
  const access = { contract: assignmentsContract, installationId: inst, authorityRevision: '7', groups: [{ id: term, label: 'Sales', revision: '1', termIds: [] }],
    assignments: [{ id: assignment, termId: term, personId: person, capability: 'finance', sourceKind: 'direct', groupId: null,
      startsAt: '2026-12-22T00:00:00Z', expiresAt: '2027-01-22T00:00:00Z', expired: false }] };
  assert.equal(parseInstallationAccess(access, inst)?.authorityRevision, '7');
  assert.equal(parseInstallationAccess({ ...access, authorityRevision: '07' }, inst), null);
  assert.equal(parseInstallationAccess(access, org), null);
  const requests = { contract: accessRequestsContract, installationId: inst, canDecide: true, requests: [{ id: requestId, termId: term, personId: person,
    capability: 'studio.write', reason: 'Catalogue', days: 30, state: 'requested', requestedAt: '2026-12-22T00:00:00Z', expiresAt: '2027-01-05T00:00:00Z' }] };
  assert.equal(parseAccessRequests(requests, inst)?.requests.length, 1);
  assert.equal(parseAccessRequests({ ...requests, requests: [{ ...requests.requests[0], state: 'granted' }] }, inst), null);
});

test('sign-in returns to the apps pages, and nowhere else', () => {
  assert.equal(accountLoginReturn(`/organizations/${org.toUpperCase()}/apps`), `/organizations/${org}/apps`);
  assert.equal(accountLoginReturn(`/organizations/${org}/apps/${inst}`), `/organizations/${org}/apps/${inst}`);
  assert.equal(accountLoginReturn(`/organizations/${org}/apps/${inst}/action`), null);
  assert.equal(accountLoginReturn(`/organizations/${org}/apps/${inst}/governance`), null);
  assert.equal(accountLoginReturn(`/organizations/${org}/apps/people/action`), null);
  for (const tail of [`/${inst}/reviews`, `/${inst}/rules`, '/people']) assert.equal(accountLoginReturn(`/organizations/${org}/apps${tail}`), `/organizations/${org}/apps${tail}`);
  assert.equal(accountLoginReturn(`/organizations/${org}/apps/people/reviews`), null);
  assert.equal(accountLoginDestination(`/organizations/${org}/apps/${inst}/reviews`), 'the app’s access reviews');
  assert.equal(accountLoginDestination(`/organizations/${org}/apps/people`), 'jobs, guests and suppliers');
  assert.equal(accountLoginReturn(`/organizations/${org}/apps?notice=x`), null);
  assert.equal(accountLoginDestination(`/organizations/${org}/apps`), 'the organization’s apps');
  assert.equal(accountLoginDestination(`/organizations/${org}/apps/${inst}`), 'the app’s access page');
});

test('a member asks for access or withdraws; managers confirm an offer with their workspace reference', async () => {
  const calls: { path: string; body?: object }[] = [];
  const api = async (path: string, init?: { method?: string; body?: object }) => {
    calls.push({ path, ...(init?.body ? { body: init.body } : {}) });
    if (path.endsWith('/access-requests')) return json({ contract: accessRequestsContract, request: { id: requestId, state: 'requested', capability: 'studio.write' } });
    if (path.endsWith('/cancel')) return json({ contract: accessRequestsContract, request: { id: requestId, state: 'cancelled' } });
    if (path.endsWith('/confirmation')) return json({ contract: installationsContract, installation: { id: inst, state: 'confirmed' } });
    return json({ error: 'nope' }, 500);
  };
  const deps = { hasSession: async () => true, api };
  const path = `/organizations/${org}/apps/action`;
  let response = await handleCompanyAppsAction(post(path, { intent: 'request', installationId: inst, capability: 'studio.write', reason: ' Catalogue ', days: '30' }), origin, org, deps);
  assert.equal(location(response), `/organizations/${org}/apps?notice=requested`);
  assert.deepEqual(calls[0], { path: `/v1/organization-installations/${inst}/access-requests`, body: { capability: 'studio.write', reason: 'Catalogue', days: 30 } });
  response = await handleCompanyAppsAction(post(path, { intent: 'request', installationId: inst, capability: 'admin', reason: 'x', days: '30' }), origin, org, deps);
  assert.equal(location(response), `/organizations/${org}/apps?notice=invalid_access_request`);
  response = await handleCompanyAppsAction(post(path, { intent: 'cancel', installationId: inst, requestId }), origin, org, deps);
  assert.equal(location(response), `/organizations/${org}/apps?notice=request_cancelled`);
  response = await handleCompanyAppsAction(post(path, { intent: 'accept', installationId: inst, revision: '1', workspaceBindingRef: 'workspace/a' }), origin, org, deps);
  assert.equal(location(response), `/organizations/${org}/apps?notice=confirmed`);
  assert.deepEqual(calls.at(-1)!.body, { decision: 'accept', expectedRevision: '1', workspaceBindingRef: 'workspace/a' });
  // Wrong origin, extra fields and signed-out sessions change nothing.
  assert.equal((await handleCompanyAppsAction(post(path, { intent: 'cancel', installationId: inst, requestId }, 'https://evil.example'), origin, org, deps)).status, 403);
  assert.equal((await handleCompanyAppsAction(post(path, { intent: 'cancel', installationId: inst, requestId, personId: person }), origin, org, deps)).status, 400);
  const before = calls.length;
  response = await handleCompanyAppsAction(post(path, { intent: 'cancel', installationId: inst, requestId }), origin, org, { ...deps, hasSession: async () => false });
  assert.match(location(response), /notice=action_not_saved/); assert.equal(calls.length, before);
});

test('managers give access by AccessLobby ID, decide requests, and see a refusal instead of a false success', async () => {
  const calls: { path: string; body?: object }[] = [];
  let assignResult: Response = json({ contract: assignmentsContract, id: assignment, revision: '8', changed: true });
  const api = async (path: string, init?: { method?: string; body?: object }) => {
    calls.push({ path, ...(init?.body ? { body: init.body } : {}) });
    if (path.endsWith(`/members/${person}/term`)) return json({ contract: installationsContract, installationId: inst, personId: person, termId: term, revision: '1' });
    if (path.endsWith('/assignments')) return assignResult;
    if (path.endsWith('/decision')) return json({ contract: accessRequestsContract, request: { id: requestId, state: 'approved' } });
    return json({ error: 'term_not_found' }, 404);
  };
  const deps = { hasSession: async () => true, api };
  const path = `/organizations/${org}/apps/${inst}/action`, pageUrl = `/organizations/${org}/apps/${inst}`;
  let response = await handleInstallationAccessAction(post(path, { intent: 'give', personId: person.toUpperCase(), capability: 'finance', days: '30', authorityRevision: '7' }), origin, org, inst, deps);
  assert.equal(location(response), `${pageUrl}?notice=given`);
  const given = calls.find(call => call.path.endsWith('/assignments'))!.body as Record<string, unknown>;
  assert.equal(given.termId, term); assert.equal(given.expectedAuthorityRevision, '7'); assert.deepEqual(given.source, { kind: 'direct' });
  assignResult = json({ error: 'stale_authority' }, 409);
  response = await handleInstallationAccessAction(post(path, { intent: 'give', personId: person, capability: 'finance', days: '30', authorityRevision: '7' }), origin, org, inst, deps);
  assert.equal(location(response), `${pageUrl}?notice=stale_authority`);
  assignResult = json({ contract: 'something-else', changed: true });
  response = await handleInstallationAccessAction(post(path, { intent: 'give', personId: person, capability: 'finance', days: '30', authorityRevision: '7' }), origin, org, inst, deps);
  assert.equal(location(response), `${pageUrl}?notice=unavailable`, 'An unexpected answer is never shown as success');
  response = await handleInstallationAccessAction(post(path, { intent: 'give', personId: term, capability: 'finance', days: '30', authorityRevision: '7' }), origin, org, inst, deps);
  assert.equal(location(response), `${pageUrl}?notice=term_not_found`);
  response = await handleInstallationAccessAction(post(path, { intent: 'give', personId: person, capability: 'finance', days: '500', authorityRevision: '7' }), origin, org, inst, deps);
  assert.equal(location(response), `${pageUrl}?notice=invalid`);
  response = await handleInstallationAccessAction(post(path, { intent: 'approve', requestId, note: 'Until launch' }), origin, org, inst, deps);
  assert.equal(location(response), `${pageUrl}?notice=approved`);
  assert.deepEqual(calls.at(-1), { path: `/v1/organization-installations/${inst}/access-requests/${requestId}/decision`, body: { decision: 'approve', note: 'Until launch' } });
});
