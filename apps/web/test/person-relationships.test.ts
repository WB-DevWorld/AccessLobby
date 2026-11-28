import assert from 'node:assert/strict';
import test from 'node:test';
import { adminContract } from '../lib/admin-model';
import { loadPersonRelationships, parsePersonApplications, parsePersonMemberships, parsePersonRelationshipQuery,
  personRelationshipAuditHref, personRelationshipRecordHref, personRelationshipsHref, personRelationshipsPath } from '../lib/person-relationships';

const personId = '11000000-0000-4000-8000-000000000001';
const otherPerson = '11000000-0000-4000-8000-000000000002';
const orgId = (n: number) => `22000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const appId = (n: number) => `33000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const at = '2026-01-02T03:04:05.000Z';
const membership = { organizationId: orgId(1), organizationName: 'Stored organization', organizationStatus: 'suspended',
  role: 'administrator', membershipStatus: 'active', joinedAt: at, endedAt: null };
const application = { id: appId(1), clientId: 'stored-client', name: 'Stored application', status: 'requested', trustClass: 'unreviewed',
  visibility: 'hidden', admission: 'grant_required', createdAt: at, activatedAt: null };
const envelope = (section: 'memberships' | 'applications', rows: unknown[], nextCursor: string | null = null) =>
  ({ contract: adminContract, personId, [section]: rows, nextCursor });

test('person membership parsing preserves separate organization and membership state and strips private identity claims', () => {
  const value = envelope('memberships', [{ ...membership, profileEmail: 'private@example.test', providerSubject: 'private-subject', verified: true, sid: 'private-session' }]);
  assert.deepEqual(parsePersonMemberships(value, personId.toUpperCase()), { personId, items: [membership], nextCursor: null });
  for (const replacement of [{ organizationId: '../../another' }, { organizationName: 'bad\nname' }, { organizationName: 'x'.repeat(121) },
    { organizationName: 'x' }, { organizationStatus: 'verified' }, { role: 'operator' }, { membershipStatus: 'suspended' },
    { joinedAt: '2026-02-31T03:04:05.000Z' }, { endedAt: 'today' }, { joinedAt: null }]) {
    assert.equal(parsePersonMemberships(envelope('memberships', [{ ...membership, ...replacement }]), personId), null);
  }
  for (const status of ['active', 'left', 'removed']) {
    assert.equal(parsePersonMemberships(envelope('memberships', [{ ...membership, membershipStatus: status }]), personId)?.items[0]?.membershipStatus, status);
  }
});

test('owned application parsing retains all actual lifecycle states and validates registry facts', () => {
  assert.deepEqual(parsePersonApplications(envelope('applications', [{ ...application, redirectUri: 'https://private.example/cb', originChallenge: 'private-proof',
    issuer: 'https://private-issuer.example/', sub: 'private-subject' }]), personId)?.items, [application]);
  for (const status of ['requested', 'cancelled', 'suspended']) {
    assert.equal(parsePersonApplications(envelope('applications', [{ ...application, status }]), personId)?.items[0]?.status, status);
  }
  const active = { ...application, status: 'active', trustClass: 'first_party', activatedAt: at };
  assert.deepEqual(parsePersonApplications(envelope('applications', [active]), personId)?.items, [active]);
  for (const replacement of [{ id: '../../applications' }, { clientId: 'https://elsewhere/' }, { clientId: 'x'.repeat(81) }, { name: '' },
    { status: 'approved' }, { trustClass: 'verified' }, { visibility: 'public' }, { admission: 'organization_members' },
    { createdAt: '2026-02-31T03:04:05.000Z' }, { activatedAt: 'yesterday' }, { status: 'active' },
    { status: 'active', trustClass: 'first_party' }, { status: 'active', activatedAt: at }]) {
    assert.equal(parsePersonApplications(envelope('applications', [{ ...application, ...replacement }]), personId), null);
  }
});

test('relationship pages enforce target, max25, strict ascending native keys and truthful continuation', () => {
  const memberships = Array.from({ length: 25 }, (_, n) => ({ ...membership, organizationId: orgId(n) }));
  const applications = Array.from({ length: 25 }, (_, n) => ({ ...application, id: appId(n) }));
  for (const [section, rows, parse, last] of [
    ['memberships', memberships, parsePersonMemberships, orgId(24)], ['applications', applications, parsePersonApplications, appId(24)],
  ] as const) {
    assert.equal(parse(envelope(section, rows, last), personId)?.nextCursor, last);
    assert.deepEqual(parse(envelope(section, []), personId)?.items, []);
    assert.equal(parse({ ...envelope(section, rows), contract: 'another-contract' }, personId), null);
    assert.equal(parse({ ...envelope(section, rows), personId: otherPerson }, personId), null);
    assert.equal(parse(envelope(section, [...rows, rows[0]]), personId), null);
    assert.equal(parse(envelope(section, rows, personId), personId), null);
    assert.equal(parse(envelope(section, [], last), personId), null);
    assert.equal(parse(envelope(section, [rows[0]], last), personId), null);
    assert.equal(parse(envelope(section, [...rows].reverse()), personId), null);
    assert.equal(parse(envelope(section, [rows[0], rows[0]]), personId), null);
    assert.equal(parse(envelope(section, rows), personId, last), null);
    assert.equal(parse(envelope(section, rows), personId, [last]), null);
    assert.equal(parse(envelope(section, rows), 'invalid-person'), null);
  }
});

test('person relationship query and fixed native links reject repeated, unknown and cross-origin input', () => {
  assert.deepEqual(parsePersonRelationshipQuery({}), { section: 'memberships' });
  assert.deepEqual(parsePersonRelationshipQuery({ section: 'applications', after: appId(1).toUpperCase() }), { section: 'applications', after: appId(1) });
  assert.equal(personRelationshipsPath(personId.toUpperCase(), 'memberships', orgId(1)), `/v1/admin/people/${personId}/relationships/memberships?after=${orgId(1)}`);
  assert.equal(personRelationshipsHref(personId, 'applications', appId(1)), `/admin/people/${personId}/relationships?section=applications&after=${appId(1)}`);
  assert.equal(personRelationshipsHref(personId, 'memberships'), `/admin/people/${personId}/relationships?section=memberships`);
  for (const value of [null, [], 'memberships', { section: ['memberships', 'applications'] }, { after: [orgId(1)] }, { section: 'sessions' },
    { after: '' }, { after: '../../audit' }, { after: null }, { targetId: otherPerson }, Object.create({ section: 'memberships' })]) {
    assert.equal(parsePersonRelationshipQuery(value), null);
  }
  for (const id of ['//evil.example', '../people', null, [], 'private@example.test']) {
    assert.equal(personRelationshipsPath(id, 'memberships'), null);
    assert.equal(personRelationshipsHref(id, 'applications'), null);
    assert.equal(personRelationshipAuditHref(id), null);
    assert.equal(personRelationshipRecordHref('memberships', id), null);
  }
  for (const section of [null, [], ['memberships'], '../audit', 'https://evil.example/']) {
    assert.equal(personRelationshipsPath(personId, section), null);
    assert.equal(personRelationshipsHref(personId, section), null);
    assert.equal(personRelationshipRecordHref(section, orgId(1)), null);
  }
  for (const after of [null, [], [orgId(1)], '', '../../audit', 'https://evil.example/']) {
    assert.equal(personRelationshipsPath(personId, 'memberships', after), null);
    assert.equal(personRelationshipsHref(personId, 'applications', after), null);
  }
  assert.equal(personRelationshipRecordHref('memberships', orgId(1)), `/admin/organizations/${orgId(1)}`);
  assert.equal(personRelationshipRecordHref('applications', appId(1)), `/admin/applications/${appId(1)}`);
  assert.equal(personRelationshipAuditHref(personId.toUpperCase()), `/admin/audit?targetId=${personId}`);
});

test('relationship transport distinguishes unknown person and lost access without reflecting upstream errors', async () => {
  const paths: string[] = [];
  const result = await loadPersonRelationships(personId, 'memberships', undefined, async path => {
    paths.push(path); return Response.json(envelope('memberships', [membership]));
  });
  assert.deepEqual(paths, [`/v1/admin/people/${personId}/relationships/memberships`]);
  assert.deepEqual(result, { state: 'ready', data: { personId, items: [membership], nextCursor: null } });
  assert.deepEqual(await loadPersonRelationships(personId, 'applications', undefined, async () => Response.json(envelope('applications', [application]))),
    { state: 'ready', data: { personId, items: [application], nextCursor: null } });
  for (const [status, state] of [[401, 'signed-out'], [403, 'forbidden'], [404, 'not-found'], [400, 'invalid-query'], [500, 'unavailable'], [503, 'unavailable']] as const) {
    assert.deepEqual(await loadPersonRelationships(personId, 'memberships', undefined,
      async () => Response.json({ error: 'private-internal-details' }, { status })), { state });
  }
  assert.deepEqual(await loadPersonRelationships(personId, 'memberships', undefined, async () => { throw new Error('private-details'); }), { state: 'unavailable' });
  for (const response of [Response.json(envelope('applications', [application])), Response.json({ ...envelope('memberships', [membership]), personId: otherPerson }),
    new Response('invalid-json'), Response.json(null)]) {
    assert.deepEqual(await loadPersonRelationships(personId, 'memberships', undefined, async () => response), { state: 'unavailable' });
  }
  let calls = 0;
  for (const [id, after] of [['invalid', undefined], [personId, []], [personId, 'https://evil.example/']] as const) {
    assert.deepEqual(await loadPersonRelationships(id, 'memberships', after, async () => { calls++; return Response.json({}); }), { state: 'invalid-query' });
  }
  assert.equal(calls, 0);
});
