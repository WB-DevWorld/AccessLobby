import assert from 'node:assert/strict';
import { test } from 'node:test';
import { invitationState, loadOrganizationInvitations, loadOrganizationMembers, loadOrganizationOverview,
  parseOrganizationInvitations, parseOrganizationMembers, parseOrganizationOverview, parseWorkspaceQuery,
  workspaceHref, type OrganizationInvitation } from '../lib/organization-workspace';

const org = '11111111-1111-4111-8111-111111111111', person = '22222222-2222-4222-8222-222222222222',
  other = '33333333-3333-4333-8333-333333333333', invite = '44444444-4444-4444-8444-444444444444';
const asOf = '2026-12-01T01:00:00.000Z';
const envelope = (contract: string) => ({ contract, person: { id: person }, organizationId: org, viewerRole: 'owner' });
const memberEnvelope = (members: unknown[], nextCursor: string | null = null) =>
  ({ ...envelope('accesslobby.organization-members.v0.1'), members, nextCursor });
const invitation: OrganizationInvitation = { id: invite, personId: other, role: 'member', status: 'pending', pendingExpired: true,
  expiresAt: '2026-11-30T01:00:00.000Z', createdAt: '2026-11-23T01:00:00.000Z', decidedAt: null, canReplace: true, canRevoke: false };
const invitationEnvelope = (invitations: unknown[], nextCursor: string | null = null) =>
  ({ ...envelope('accesslobby.organization-invitations.v0.1'), asOf, invitations, nextCursor });

test('member pages bind the actor and organization without deriving viewer authority from their rows', () => {
  const overview = { ...envelope('accesslobby.organization-overview.v0.1'), organization: { id: org, name: 'A real organization' } };
  assert.deepEqual(parseOrganizationOverview(overview, org, person), { organization: overview.organization, viewerRole: 'owner', profile: null, staffImport: false, contacts: null, ownName: null, memberListVisibleTo: 'everyone' });
  const profiled = { ...overview, organization: { ...overview.organization, organizationType: 'cooperative', typeStatus: 'self_described', businessCategory: 'Cocoa farming' } };
  assert.deepEqual(parseOrganizationOverview(profiled, org, person), { organization: overview.organization, viewerRole: 'owner',
    profile: { organizationType: 'cooperative', typeStatus: 'self_described', businessCategory: 'Cocoa farming' }, staffImport: false, contacts: null, ownName: null, memberListVisibleTo: 'everyone' });
  // A malformed profile is unavailable; it never invalidates the overview or invents a value.
  for (const patch of [{ organizationType: 'supplier' }, { typeStatus: 'trusted' }, { organizationType: null, typeStatus: 'verified' }, { businessCategory: ' x' }]) {
    assert.equal(parseOrganizationOverview({ ...profiled, organization: { ...profiled.organization, ...patch } }, org, person)?.profile, null);
  }
  assert.equal(parseOrganizationOverview({ ...overview, person: { id: other } }, org, person), null);
  assert.equal(parseOrganizationOverview({ ...overview, organization: { id: other, name: 'Other organization' } }, org, person), null);
  assert.equal(parseOrganizationOverview({ ...overview, viewerRole: 'realm_admin' }, org, person), null);
  const members = Array.from({ length: 25 }, (_, i) => ({ personId: `50000000-0000-4000-8000-${String(i).padStart(12, '0')}`, role: 'member' }));
  const last = members.at(-1)!.personId;
  assert.equal(parseOrganizationMembers(memberEnvelope(members, last), org, person)?.viewerRole, 'owner');
  assert.equal(parseOrganizationMembers(memberEnvelope(members, last), org, person)?.members.length, 25);
  for (const value of [memberEnvelope([...members, members[0]]), memberEnvelope(members, other), memberEnvelope(members.slice(1), last),
    memberEnvelope([members[1], members[0]]), { ...memberEnvelope(members), person: { id: other } },
    { ...memberEnvelope(members), organizationId: other }, memberEnvelope([{ personId: other, role: 'operator' }])]) {
    assert.equal(parseOrganizationMembers(value, org, person), null);
  }
  assert.equal(parseOrganizationMembers(memberEnvelope(members), org, person, { role: 'owner' }), null);
  assert.equal(parseOrganizationMembers(memberEnvelope(members), org, person, { personIdPrefix: 'abcd' }), null);
  assert.equal(parseOrganizationMembers(memberEnvelope(members), org, person, { after: last }), null);
});

test('invitation pages distinguish expiry from terminal decisions and refuse invented management authority', () => {
  assert.equal(parseOrganizationInvitations(invitationEnvelope([invitation]), org, person)?.invitations[0]?.pendingExpired, true);
  assert.equal(invitationState(invitation), 'expired');
  const revoked = { ...invitation, status: 'revoked', pendingExpired: false, decidedAt: asOf };
  assert.equal(parseOrganizationInvitations(invitationEnvelope([revoked]), org, person)?.invitations[0]?.status, 'revoked');
  for (const replacement of [{ pendingExpired: false }, { status: 'expired' }, { role: 'owner' }, { canRevoke: true },
    { status: 'accepted', pendingExpired: false, canReplace: true }, { expiresAt: '2026-02-31T01:00:00.000Z' },
    { personId: 'private@example.invalid' }, { canReplace: 'true' }]) {
    assert.equal(parseOrganizationInvitations(invitationEnvelope([{ ...invitation, ...replacement }]), org, person), null);
  }
  assert.equal(parseOrganizationInvitations({ ...invitationEnvelope([invitation]), viewerRole: 'member' }, org, person), null);
  assert.equal(parseOrganizationInvitations({ ...invitationEnvelope([{ ...invitation, role: 'administrator' }]), viewerRole: 'administrator' }, org, person), null);
  assert.equal(parseOrganizationInvitations(invitationEnvelope([invitation]), org, person, { status: 'pending' }), null);
  assert.equal(parseOrganizationInvitations(invitationEnvelope([invitation]), org, person, { invitationId: other }), null);
  assert.equal(parseOrganizationInvitations(invitationEnvelope([invitation]), org, person, { status: 'expired', invitationId: invite })?.invitations.length, 1);
  const clean = parseOrganizationInvitations(invitationEnvelope([{ ...invitation, providerSubject: 'private', email: 'private@example.invalid' }]), org, person);
  assert.deepEqual(clean?.invitations, [invitation]);
});

test('native workspace filter links preserve fixed paths and reset cursors when filters change', () => {
  assert.equal(workspaceHref(org, 'overview'), `/organizations/${org}`);
  assert.equal(workspaceHref(org, 'members', { role: 'member', personIdPrefix: 'ABCD', after: other }),
    `/organizations/${org}?section=members&role=member&personIdPrefix=abcd&after=${other}`);
  assert.equal(workspaceHref(org, 'invitations', { status: 'expired', invitationId: invite }),
    `/organizations/${org}?section=invitations&status=expired&invitationId=${invite}`);
  assert.deepEqual(parseWorkspaceQuery({}), { section: 'overview', members: {}, invitations: {} });
  assert.deepEqual(parseWorkspaceQuery({ section: 'members', role: 'member' }), { section: 'members', members: { role: 'member' }, invitations: {} });
  for (const value of [{ section: ['members'] }, { section: 'other' }, { role: 'owner' }, { section: 'members', status: 'pending' },
    { section: 'invitations', role: 'owner' }, { section: 'members', after: '' }, { section: 'invitations', invitationId: ['x'] },
    { section: 'members', personIdPrefix: 'abcd%' }, { notice: ['created'] }, { section: 'members', limit: '10000' }]) assert.equal(parseWorkspaceQuery(value), null);
  assert.equal(workspaceHref('//outside.invalid/', 'members'), null);
  assert.equal(workspaceHref(org, 'members', { after: other, redirect: 'https://outside.invalid/' }), null);
});

test('bounded transports distinguish access loss from unavailable data and never fall back to legacy detail', async () => {
  const paths: string[] = [];
  const memberPage = await loadOrganizationMembers(org, person, { role: 'member' }, async path => {
    paths.push(path); return Response.json(memberEnvelope([{ personId: other, role: 'member' }]));
  });
  assert.equal(memberPage.state, 'ready'); assert.deepEqual(paths, [`/v1/organizations/${org}/members?role=member`]);
  for (const [status, state] of [[400, 'invalid-query'], [401, 'signed-out'], [403, 'forbidden'], [404, 'not-found'], [503, 'unavailable']] as const) {
    assert.deepEqual(await loadOrganizationOverview(org, person, async () => Response.json({ error: 'private' }, { status })), { state });
  }
  let calls = 0;
  assert.deepEqual(await loadOrganizationInvitations(org, person, { status: ['pending'] }, async () => { calls++; return Response.json({}); }), { state: 'invalid-query' });
  assert.equal(calls, 0);
  assert.deepEqual(await loadOrganizationOverview(org, person, async () => Response.json({ viewerRole: 'owner' })), { state: 'unavailable' });
  assert.deepEqual(await loadOrganizationMembers(org, person, {}, async () => { throw new Error('private transport'); }), { state: 'unavailable' });
});
