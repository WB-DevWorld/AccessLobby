import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { OrganizationSuspended } from '../components/organization-suspended';
import { accountLanding, parseAccountContexts } from '../lib/account-landing';
import type { AdminAccess } from '../lib/admin-model';
import { operatorLoginReturn } from '../lib/auth-return';
import { defaultLegalLinks } from '../lib/legal-link-defaults';
import { auditActionLabels } from '../lib/operator-investigation';
import { handleOrganizationSuspension, loadSuspendedStanding, organizationSuspensionNotices, parseAdminOrganizationSuspension, parseOrganizationStanding,
  suspensionReasons, type OrganizationStanding } from '../lib/organization-suspension';

const org = '11111111-1111-4111-8111-111111111111', person = '22222222-2222-4222-8222-222222222222', origin = 'https://accounts.example.test', when = '2027-01-05T10:00:00.000Z';
const page = `/admin/organizations/${org}/suspension`;

test('the operator page trusts only a complete answer about the organization it asked for (ORG-003)', () => {
  const change = { version: '1', status: 'suspended', reason: 'fraud', reference: 'case:1', changedBy: person, changedAt: when };
  const detail = (patch = {}) => ({ contract: 'accesslobby.organization-suspension.v0.1', organization: { id: org, name: 'Sample', status: 'suspended', version: '1' },
    reach: { members: 2, installations: 1, services: 0, applications: 1 }, activeApplications: [{ id: person, name: 'Counter' }], changes: [change], permission: 'allowed', ...patch });
  assert.equal(parseAdminOrganizationSuspension(detail(), org)?.changes[0]?.reason, 'fraud');
  for (const patch of [{ contract: 'x' }, { permission: 'yes' }, { reach: { members: -1, installations: 1, services: 0, applications: 1 } }, { changes: [{ ...change, reason: null }] },
    { changes: [{ ...change, status: 'active' }] }, { changes: [{ ...change, reason: 'constructor' }] }, { activeApplications: [{ id: 'x', name: 'Counter' }] }, { organization: { id: person, name: 'Sample', status: 'active', version: '0' } }]) {
    assert.equal(parseAdminOrganizationSuspension(detail(patch), org), null, JSON.stringify(patch));
  }
  assert.equal(operatorLoginReturn(page), page);
  assert.equal(operatorLoginReturn(`/admin/people/${org}/suspension`), null);
  assert.equal(operatorLoginReturn(`${page}/action`), null);
  assert(auditActionLabels['operator.organization.suspended'] && auditActionLabels['operator.organization.reinstated']);
});

test('the operator form sends exactly one decision and reports only what the answer confirms (ORG-003)', async () => {
  const sent: object[] = [];
  const answer = (status: string) => () => Response.json({ contract: 'accesslobby.organization-suspension.v0.1', changed: true, organization: { id: org, status, version: '1' } });
  const run = (fields: Record<string, string>, reply: () => Response = answer('suspended'), managePeople = true, from = origin) => handleOrganizationSuspension(
    new Request(`${origin}${page}/action`, { method: 'POST', headers: { origin: from, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields) }), origin, org, {
      getAccess: async () => ({ state: 'ready', access: { roles: [], capabilities: { read: true, managePeople } } as unknown as AdminAccess }),
      api: async (path, init) => { assert.equal(path, `/v1${page}`); sent.push(init.body); return reply(); } });
  const suspend = { status: 'suspended', expectedVersion: '0', reference: ' case:1 ', reason: 'fraud', confirmationName: ' Sample ' }, lift = { status: 'active', expectedVersion: '1', reference: 'case:2' };
  const notice = async (response: Promise<Response>) => new URL((await response).headers.get('location')!).searchParams.get('notice');
  assert.equal(await notice(run(suspend)), 'suspended');
  assert.equal(await notice(run(lift, answer('active'))), 'active');
  assert.deepEqual(sent, [{ status: 'suspended', reason: 'fraud', reference: 'case:1', expectedVersion: '0', confirmationName: 'Sample' },
    { status: 'active', reason: null, reference: 'case:2', expectedVersion: '1', confirmationName: null }]);
  assert.equal(await notice(run(lift, answer('suspended'))), 'unavailable', 'an answer that does not match the request is not success');
  for (const [status, code] of [[409, 'stale_organization_suspension'], [409, 'organization_name_mismatch'], [403, 'own_organization_suspension'], [403, 'operator_step_up_required']] as const) {
    assert.equal(await notice(run(suspend, () => Response.json({ error: code }, { status }))), code); assert(organizationSuspensionNotices[code]);
  }
  const before = sent.length;
  assert.equal(await notice(run({ ...suspend, reason: 'toString' })), 'invalid_organization_suspension');
  assert.equal(await notice(run({ ...suspend, reference: 'a b' })), 'invalid_organization_suspension');
  assert.equal((await run({ ...lift, reason: 'fraud' })).status, 400);
  assert.equal((await run({ ...suspend, status: 'gone' })).status, 400);
  assert.equal((await run(suspend, undefined, false)).status, 403);
  assert.equal((await run(suspend, undefined, true, 'https://evil.example.test')).status, 403);
  assert.equal(sent.length, before, 'refused forms send nothing');
});

test('a member of a suspended organization reads what happened and can leave (ORG-003)', async () => {
  const standing: OrganizationStanding = { id: org, name: 'Sample', role: 'owner', status: 'suspended', since: when, reason: 'impersonation' };
  const reply = (patch = {}) => ({ contract: 'accesslobby.organization-standing.v0.1', organization: { ...standing, ...patch } });
  assert.deepEqual(parseOrganizationStanding(reply(), org), standing);
  for (const patch of [{ id: person }, { role: 'boss' }, { since: 'soon' }, { reason: 'secret_detail' }]) assert.equal(parseOrganizationStanding(reply(patch), org), null);
  assert.equal(await loadSuspendedStanding(org, async () => Response.json(reply({ status: 'active' }))), null);
  assert.equal(await loadSuspendedStanding(org, async () => Response.json({ error: 'organization_not_found' }, { status: 404 })), null);
  assert.equal(await loadSuspendedStanding(org, async () => { throw new Error('offline'); }), null);

  const html = (patch: Partial<OrganizationStanding> = {}) => renderToStaticMarkup(createElement(OrganizationSuspended, { standing: { ...standing, ...patch }, personId: person, legal: defaultLegalLinks }));
  assert(html().includes(suspensionReasons.impersonation.told)); assert.match(html(), /mistake\?/);
  assert.match(html(), /name="intent" value="leave"/);
  const member = html({ role: 'member', reason: null });
  assert.doesNotMatch(member, /mistake\?/); assert.match(member, /Nothing was deleted/);

  const contexts = (suspendedOrganizations?: unknown) => ({ person: { id: person }, contexts: [{ type: 'personal' }], invitations: [], ...(suspendedOrganizations === undefined ? {} : { suspendedOrganizations }) });
  const row = { id: org, name: 'Sample', role: 'member', since: when };
  assert.equal(accountLanding(parseAccountContexts(contexts([row]), person)!), '/contexts', 'the page that explains it');
  assert.equal(accountLanding(parseAccountContexts(contexts(), person)!), '/account', 'an answer of the release before');
  assert.equal(parseAccountContexts(contexts([{ ...row, role: 'boss' }]), person), null);
});
