import assert from 'node:assert/strict';
import test from 'node:test';
import { applicationReadinessContract, parseApplicationReadiness, readinessReviewLabel } from '../lib/application-readiness-model';

const id = '18b72d01-8ac8-4afe-b75b-779c2ec09745';
const jobId = 'c76d5f6b-f8f6-413b-b06b-19bfc95ff187';
const date = '2026-11-28T18:00:00.000Z';
const proof = { recordedAt: date, matchesCallback: true };
const review = { decision: 'approved', reviewedAt: date, configurationMatches: true, independent: true, authorizationCurrent: true };
const prerequisites = { ownerActive: true, requestEligible: true, configurationValid: true, recordedOriginProof: proof, review, recordedChecksMet: true };
const application = { id, clientId: 'ready-app', name: 'Readiness app', status: 'requested', trustClass: 'unreviewed', activatedAt: null };
const latestJob = { id: jobId, status: 'queued', attempt: 0, maxAttempts: 5, createdAt: date, updatedAt: date,
  lastError: null, retryable: false, configurationMatches: true, reviewMatches: true, authorityCurrent: true };
const response = { contract: applicationReadinessContract, application, prerequisites, latestJob };

test('readiness parsing selects exact safe fields and separates recorded prerequisites from activation', () => {
  const parsed = parseApplicationReadiness({ ...response, credential: 'never-return', application: { ...application, originChallenge: 'never-return' },
    prerequisites: { ...prerequisites, iamVerified: true, review: { ...review, reviewerSubject: 'never-return' } },
    latestJob: { ...latestJob, leaseToken: 'never-return', requestedBy: id } });
  assert.ok(parsed);
  assert.deepEqual(parsed, { application, prerequisites, latestJob });
  assert.equal(parsed.application.status, 'requested');
  assert.equal(parsed.prerequisites.recordedChecksMet, true);
  assert.equal(JSON.stringify(parsed).includes('never-return'), false);
  assert.equal('iamVerified' in parsed.prerequisites, false);
  const absent = { ...response, prerequisites: { ...prerequisites, recordedOriginProof: { recordedAt: null, matchesCallback: false },
    review: null, recordedChecksMet: false }, latestJob: null };
  assert.equal(parseApplicationReadiness(absent)?.latestJob, null);
  assert.equal(parseApplicationReadiness(absent)?.prerequisites.review, null);
  const active = { ...response, application: { ...application, status: 'active', trustClass: 'first_party', activatedAt: date },
    prerequisites: { ...prerequisites, requestEligible: false, recordedChecksMet: false }, latestJob: null };
  assert.equal(parseApplicationReadiness(active)?.application.status, 'active');
});

test('readiness parsing rejects malformed or inconsistent prerequisites instead of presenting readiness', () => {
  for (const input of [null, [], {}, { ...response, contract: 'wrong' }, { ...response, application: null },
    { ...response, application: { ...application, id: 'bad' } },
    { ...response, application: { ...application, status: 'healthy' } },
    { ...response, application: { ...application, trustClass: 'verified' } },
    { ...response, application: { ...application, activatedAt: '2026-02-30T00:00:00.000Z' } },
    { ...response, prerequisites: { ...prerequisites, ownerActive: 'true' } },
    { ...response, prerequisites: { ...prerequisites, requestEligible: false } },
    { ...response, prerequisites: { ...prerequisites, review: undefined } },
    { ...response, prerequisites: { ...prerequisites, recordedOriginProof: { recordedAt: null, matchesCallback: true } } },
    { ...response, prerequisites: { ...prerequisites, review: { ...review, decision: 'pending' } } },
    { ...response, prerequisites: { ...prerequisites, review: { ...review, reviewedAt: '2026-02-30T00:00:00.000Z' } } },
    { ...response, prerequisites: { ...prerequisites, review: { ...review, authorizationCurrent: 'true' } } }]) {
    assert.equal(parseApplicationReadiness(input), null, JSON.stringify(input));
  }
  for (const key of ['ownerActive', 'configurationValid']) {
    assert.equal(parseApplicationReadiness({ ...response, prerequisites: { ...prerequisites, [key]: false } }), null);
    assert.ok(parseApplicationReadiness({ ...response, prerequisites: { ...prerequisites, [key]: false, recordedChecksMet: false } }));
  }
  for (const key of ['configurationMatches', 'independent', 'authorizationCurrent']) {
    assert.equal(parseApplicationReadiness({ ...response, prerequisites: { ...prerequisites, review: { ...review, [key]: false } } }), null);
    assert.ok(parseApplicationReadiness({ ...response, prerequisites: { ...prerequisites, review: { ...review, [key]: false }, recordedChecksMet: false } }));
  }
});

test('readiness job parsing requires exact bounded state and safe categorical errors', () => {
  for (const changed of [{ id: 'bad' }, { status: 'healthy' }, { attempt: -1 }, { attempt: 6 }, { maxAttempts: 6 },
    { maxAttempts: 0 }, { attempt: '1' }, { createdAt: '2026-02-30T00:00:00.000Z' }, { updatedAt: 'today' },
    { retryable: true }, { status: 'failed', attempt: 5, retryable: true }, { lastError: 'raw-private-message' },
    { lastError: 'activation_private_secret_value' }, { authorityCurrent: 'true' }, { reviewMatches: undefined }]) {
    assert.equal(parseApplicationReadiness({ ...response, latestJob: { ...latestJob, ...changed } }), null, JSON.stringify(changed));
  }
  for (const status of ['queued', 'running', 'succeeded', 'failed']) {
    assert.equal(parseApplicationReadiness({ ...response, latestJob: { ...latestJob, status, attempt: 1 } })?.latestJob?.status, status);
  }
  const failed = parseApplicationReadiness({ ...response, latestJob: { ...latestJob, status: 'failed', attempt: 1,
    lastError: 'activation_dns_unavailable', retryable: true } });
  assert.equal(failed?.latestJob?.retryable, true);
  assert.equal(failed?.latestJob?.lastError, 'activation_dns_unavailable');
});

test('readiness review labels distinguish historical/rejected/current approval without claiming app availability', () => {
  assert.equal(readinessReviewLabel(null), 'Not recorded');
  assert.equal(readinessReviewLabel({ ...review, decision: 'approved' }), 'Approved for current configuration');
  assert.equal(readinessReviewLabel({ ...review, decision: 'approved', configurationMatches: false }), 'Earlier configuration');
  assert.equal(readinessReviewLabel({ ...review, decision: 'rejected' }), 'Rejected');
  assert.equal(readinessReviewLabel({ ...review, decision: 'approved', independent: false }), 'Independent review required');
  assert.equal(readinessReviewLabel({ ...review, decision: 'approved', authorizationCurrent: false }), 'Reviewer authority changed');
});
