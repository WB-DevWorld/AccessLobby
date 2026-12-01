import assert from 'node:assert/strict';
import test from 'node:test';
import { ownedApplicationFilters, ownedApplicationPageHref, ownedApplicationPagePath, ownedApplicationPageContract,
  parseOwnedApplicationPage } from '../lib/owned-application-page';
import { ownerApplicationProgressContract, parseOwnerApplicationProgress, ownerProgressCopy } from '../lib/owner-application-progress';
import type { OwnerApplication } from '../lib/application-lifecycle';

const id = (n: number) => `70000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const filters = { q: 'my %_ app', status: 'active' as const, after: id(1) };
const application = { id: id(1), configurationHash: 'a'.repeat(64), status: 'requested', trustClass: 'unreviewed', admission: 'grant_required' } as const;
const progress = { contract: ownerApplicationProgressContract, applicationId: application.id, configurationHash: application.configurationHash,
  registryStatus: 'requested', phase: 'domain_required', recordedProof: { recordedAt: null, matchesCurrentCallback: false },
  review: null, approvalCurrent: false, activation: null, canManageEntry: false, freshDnsChecked: false, consumerUsabilityChecked: false, configurationValid: true };
const approved = { ...progress, phase: 'ready_for_operator', recordedProof: { recordedAt: '2026-12-01T19:00:00.000Z', matchesCurrentCallback: true },
  review: { recordedDecision: 'approved', configurationMatches: true, independent: true, authorizationCurrent: true }, approvalCurrent: true };

test('portfolio native filters and paging retain search/status while first-page links clear the cursor', () => {
  assert.deepEqual(ownedApplicationFilters({ q: '  name  ', status: 'requested', after: id(2), notice: 'requested' }),
    { q: 'name', status: 'requested', after: id(2) });
  assert.equal(ownedApplicationPagePath(filters), `/v1/applications/mine-page?q=my+%25_+app&status=active&after=${id(1)}`);
  assert.equal(ownedApplicationPageHref(filters), '/apps/manage?q=my+%25_+app&status=active');
  assert.equal(ownedApplicationPageHref(filters, id(25)), `/apps/manage?q=my+%25_+app&status=active&after=${id(25)}`);
  for (const query of [{ q: ['a', 'b'] }, { status: ['active'] }, { after: ['bad'] }, { q: '\n' }, { q: 'x'.repeat(121) },
    { status: 'approved' }, { after: 'invalid' }, { personId: id(1) }]) assert.equal(ownedApplicationFilters(query), null);
});

test('portfolio parser accepts only bounded ordered results for the requested filters and strips undeclared fields', () => {
  const applications = Array.from({ length: 25 }, (_, n) => ({ id: id(n + 1), clientId: `owned-${n + 1}`, name: `Owned app ${n + 1}`,
    platform: 'web', status: 'active', visibility: 'hidden', admission: 'grant_required', createdAt: '2026-12-01T19:00:00.123Z',
    providerSubject: 'private-provider', token: 'private-token' }));
  const value = { contract: ownedApplicationPageContract, applications, nextCursor: id(25), query: { q: filters.q, status: filters.status } };
  const parsed = parseOwnedApplicationPage(value, filters); assert.equal(parsed?.applications.length, 25);
  assert.equal(JSON.stringify(parsed).includes('private-provider'), false); assert.equal(JSON.stringify(parsed).includes('private-token'), false);
  for (const invalid of [{ ...value, contract: 'legacy' }, { ...value, applications: [...applications, applications[0]] },
    { ...value, applications: [applications[0], applications[0]], nextCursor: null }, { ...value, applications: [...applications].reverse() },
    { ...value, nextCursor: id(24) }, { ...value, query: { q: 'another search', status: 'active' } },
    { ...value, applications: [{ ...applications[0], status: 'approved' }], nextCursor: null }]) {
    assert.equal(parseOwnedApplicationPage(invalid, filters), null);
  }
});

test('owner progress retains a recorded approval without presenting changed authority as current approval', () => {
  assert.equal(parseOwnerApplicationProgress(progress, application)?.phase, 'domain_required');
  assert.equal(parseOwnerApplicationProgress(approved, application)?.phase, 'ready_for_operator');
  const stale = { ...approved, phase: 'review_required', approvalCurrent: false,
    review: { ...approved.review, authorizationCurrent: false, reviewerPersonId: 'private-reviewer' } };
  const result = parseOwnerApplicationProgress(stale, application);
  assert.equal(result?.review?.recordedDecision, 'approved'); assert.equal(result?.approvalCurrent, false);
  assert.equal(JSON.stringify(result).includes('private-reviewer'), false);
  assert.match(ownerProgressCopy.review_required.description, /current review/);
});

test('owner progress refuses cross-request snapshots, invented health checks and contradictory activation states', () => {
  for (const invalid of [{ ...approved, applicationId: id(2) }, { ...approved, configurationHash: 'b'.repeat(64) },
    { ...approved, registryStatus: 'active' }, { ...approved, phase: 'active' }, { ...approved, freshDnsChecked: true },
    { ...approved, consumerUsabilityChecked: true }, { ...approved, canManageEntry: true }, { ...approved, configurationValid: false },
    { ...approved, approvalCurrent: true, review: null }, { ...approved, recordedProof: { recordedAt: null, matchesCurrentCallback: true } },
    { ...approved, phase: 'activation_queued', activation: { state: 'failed', current: true, configurationMatches: true } },
    { ...approved, approvalCurrent: false, review: null, activation: { state: 'queued', current: true, configurationMatches: true } }]) {
    assert.equal(parseOwnerApplicationProgress(invalid, application), null);
  }
  const active = { ...approved, registryStatus: 'active', phase: 'active', canManageEntry: true };
  const app: Pick<OwnerApplication, 'id' | 'configurationHash' | 'status' | 'trustClass' | 'admission'> = { ...application, status: 'active', trustClass: 'first_party' };
  assert.equal(parseOwnerApplicationProgress(active, app)?.phase, 'active');
  assert.match(ownerProgressCopy.active.description, /Test its sign-in/);
});
