import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CurrentIdentityResult } from '../lib/current-identity-model';
import { nameFromToken } from '../lib/current-name';
import { handleInvitationResponse } from '../lib/invitation-links';
import { handleMemberNameAction, initials, loadMemberNames, memberLabel, memberNameBatch, memberNamesContract, parseMemberNames } from '../lib/member-names';
import { loadOrganizationMembers, parseOrganizationMembers, parseWorkspaceQuery, workspaceHref } from '../lib/organization-workspace';

const origin = 'https://accesslobby.example.test', org = '11111111-1111-4111-8111-111111111111', person = '22222222-2222-4222-8222-222222222222',
  other = '33333333-3333-4333-8333-333333333333';
const identity: CurrentIdentityResult = { state: 'ready', person: { id: person, status: 'active' } };
const answer = (names: unknown) => ({ contract: memberNamesContract, organizationId: org, names });
const post = (fields: Record<string, string>, from = origin) => new Request(`${origin}/x`, { method: 'POST',
  headers: { origin: from, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields) });

test('names on one page are read in one call, and a failed read shows part of the ID instead', async () => {
  const calls: string[] = [];
  const name = memberNameBatch(org, async path => { calls.push(path); return Response.json(answer([{ personId: person, name: 'Ama Mensah' }])); });
  assert.deepEqual(await Promise.all([name(person), name(other), name(person)]), ['Ama Mensah', null, 'Ama Mensah']);
  assert.deepEqual(calls, [`/v1/organizations/${org}/member-names?ids=${person},${other}`]);
  assert.equal(await name(person), 'Ama Mensah'); assert.equal(calls.length, 1);
  for (const reply of [async () => new Response(null, { status: 503 }), async () => { throw new Error('down'); }, async () => Response.json({})]) {
    assert.deepEqual(await loadMemberNames(org, [person], reply), []);
  }
  const many = Array.from({ length: 101 }, () => person), asked: string[] = [];
  await loadMemberNames(org, many, async path => { asked.push(path); return Response.json(answer([])); });
  assert.equal(asked.length, 2);
  assert.equal(parseMemberNames({ ...answer([]), organizationId: other }, org), null);
  assert.equal(parseMemberNames(answer([{ personId: 'x', name: 'A' }]), org), null);
});

test('a label keeps part of the ID, because anyone can type any name', () => {
  assert.equal(memberLabel(person, 'Ama Mensah'), 'Ama Mensah, ID 22222222');
  assert.equal(memberLabel(person, null), 'member with ID 22222222');
  assert.deepEqual(['Ama Mensah', 'Kofi', 'Ama (Shop) Serwaa Addo', 'élodie b'].map(initials), ['AM', 'K', 'AA', 'ÉB']);
});

test('the suggested name comes only from a readable claim', () => {
  const token = (claims: object) => `x.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.y`;
  assert.equal(nameFromToken(token({ name: ' Ama Mensah ' })), 'Ama Mensah');
  for (const value of [null, 'x', token({}), token({ name: 7 }), token({ name: 'a\u202eb' }), token({ name: 'x'.repeat(81) })]) assert.equal(nameFromToken(value), null);
});

test('members can be found by name', async () => {
  assert.deepEqual(parseWorkspaceQuery({ section: 'members', name: ' Ama ' })?.members, { name: 'Ama' });
  assert.equal(parseWorkspaceQuery({ section: 'invitations', name: 'Ama' }), null);
  assert.equal(parseWorkspaceQuery({ section: 'members', name: 'x'.repeat(81) }), null);
  assert.equal(workspaceHref(org, 'members', { name: 'Ama B' }), `/organizations/${org}?section=members&name=Ama+B`);
  const value = { contract: 'accesslobby.organization-members.v0.1', person: { id: person }, organizationId: org, viewerRole: 'owner', nextCursor: null };
  // An earlier API leaves the name out.
  assert.deepEqual(parseOrganizationMembers({ ...value, members: [{ personId: person, role: 'owner' }, { personId: other, role: 'member', name: 'Kofi' }] }, org, person)?.members.map(item => item.name), [null, 'Kofi']);
  let asked = ''; await loadOrganizationMembers(org, person, { name: 'Ama' }, async path => { asked = path; return Response.json({ ...value, members: [] }); });
  assert.equal(asked, `/v1/organizations/${org}/members?name=Ama`);
});

test('the name form makes one exact call and never puts the name in a link', async () => {
  const calls: unknown[] = [], page = `${origin}/organizations/${org}`;
  const run = (fields: Record<string, string>, reply: object, status = 200) => handleMemberNameAction(post(fields), origin, org,
    { getIdentity: async () => identity, api: async (path, init) => { calls.push([path, init]); return Response.json({ contract: memberNamesContract, organizationId: org, ...reply }, { status }); } });
  const where = async (response: Promise<Response>) => (await response).headers.get('location');
  assert.equal(await where(run({ intent: 'save', name: ' Ama ' }, { name: 'Ama' })), `${page}?notice=member_name`);
  assert.equal(await where(run({ intent: 'remove', name: 'Ama' }, { name: null })), `${page}?notice=member_name_removed`);
  assert.equal(await where(run({ intent: 'visibility', visibleTo: 'managers' }, { visibleTo: 'managers' })), `${page}?section=settings&notice=member_list`);
  assert.deepEqual(calls, [[`/v1/organizations/${org}/my-name`, { method: 'PUT', body: { name: 'Ama' } }], [`/v1/organizations/${org}/my-name`, { method: 'PUT', body: { name: null } }],
    [`/v1/organizations/${org}/member-list`, { method: 'PUT', body: { visibleTo: 'managers' } }]]);
  assert.equal(await where(run({ intent: 'save', name: 'Ama' }, { name: 'Kofi' })), `${page}?error=action_unconfirmed`);
  assert.equal(await where(run({ intent: 'save', name: 'a.example' }, { error: 'invalid_member_name' }, 400)), `${page}?error=invalid_member_name`);
  assert.equal(await where(run({ intent: 'save', name: ' ' }, {})), `${page}?error=invalid_member_name`);
  assert.equal((await run({ intent: 'visibility', visibleTo: 'nobody' }, {})).status, 400);
  assert.equal((await run({ intent: 'save', name: 'Ama', personId: other }, {})).status, 400);
  assert.equal((await handleMemberNameAction(post({ intent: 'save', name: 'Ama' }, 'https://elsewhere.example'), origin, org, { getIdentity: async () => identity, api: async () => assert.fail() })).status, 403);
});

test('a name goes with an acceptance, never with a refusal', async () => {
  const bodies: unknown[] = [];
  const respond = (fields: Record<string, string>) => handleInvitationResponse(post({ intent: 'respond-invitation', confirmResponse: 'yes', ...fields }), origin, other,
    { getIdentity: async () => identity, api: async (_path, init) => { bodies.push(init.body); return Response.json({ organizationId: org, accepted: fields.decision === 'accept' }); } });
  await respond({ decision: 'accept', name: ' Ama ' }); await respond({ decision: 'decline', name: 'Ama' }); await respond({ decision: 'accept', name: '' }); await respond({ decision: 'accept' });
  assert.deepEqual(bodies, [{ decision: 'accept', name: 'Ama' }, { decision: 'decline' }, { decision: 'accept' }, { decision: 'accept' }]);
});
