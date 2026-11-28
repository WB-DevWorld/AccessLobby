import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import type { Pool } from 'pg';
import { ActivationJobStore, claimActivationJob, failActivationJob } from '../src/activation-jobs.js';
import { ApplicationReadinessStore, applicationReadinessContract } from '../src/application-readiness.js';
import { ApplicationReviewStore } from '../src/application-reviews.js';
import { manageOperatorRole } from '../src/manage-operator.js';
import { OperatorError, OperatorStore } from '../src/operators.js';
import { openIsolatedDatabase } from './isolated-database.js';

const rejected = (status: number, code: string) => (error: unknown) => error instanceof OperatorError && error.status === status && error.code === code;

async function fixture(pool: Pool) {
  const [reader, owner, reviewer, requester, appId] = Array.from({ length: 5 }, () => randomUUID()) as [string, string, string, string, string];
  for (const person of [reader, owner, reviewer, requester]) await pool.query("INSERT INTO persons(id,status) VALUES($1,'active')", [person]);
  await manageOperatorRole(pool, reader, 'grant', 'support_reader', 'readiness-reader-fixture');
  await manageOperatorRole(pool, reviewer, 'grant', 'application_reviewer', 'readiness-reviewer-fixture');
  await manageOperatorRole(pool, requester, 'grant', 'application_operator', 'readiness-requester-fixture');
  await pool.query(`INSERT INTO applications(id,client_id,name,owner_person_id,redirect_uri,logout_uri,visibility,admission,origin_challenge)
    VALUES($1,$2,'Readiness fixture',$3,'https://readiness.invalid/callback','https://readiness.invalid/',
      'hidden','grant_required','never-return-this-dns-challenge')`, [appId, `ready-${appId}`, owner]);
  await pool.query("INSERT INTO iam_subject_links(issuer,subject,person_id) VALUES('https://issuer.invalid','never-return-this-provider-subject',$1)", [owner]);
  const operators = new OperatorStore(pool);
  const readiness = new ApplicationReadinessStore(pool, operators);
  const reviews = new ApplicationReviewStore(pool, operators);
  const jobs = new ActivationJobStore(pool, operators);
  const prove = () => pool.query(`UPDATE applications SET origin_verified_at=now(),
    origin_verified_host='_accesslobby-verify.readiness.invalid' WHERE id=$1`, [appId]);
  const approve = async () => {
    const detail = await reviews.detail(reviewer, appId);
    await reviews.record(reviewer, appId, { decision: 'approved', reference: 'readiness-approval', configurationHash: detail.application.configurationHash });
    return detail.application.configurationHash;
  };
  return { reader, owner, reviewer, requester, appId, readiness, reviews, jobs, prove, approve };
}

test('real PostgreSQL readiness is current-reader-only, read-only and contains no proof/provider/lease/credential values', async () => {
  const { pool, close } = await openIsolatedDatabase();
  try {
    const f = await fixture(pool);
    const state = async () => (await pool.query(`SELECT
      (SELECT count(*)::int FROM operator_audit_events) AS audit,
      (SELECT count(*)::int FROM application_events) AS events,
      (SELECT count(*)::int FROM application_reviews) AS reviews,
      (SELECT count(*)::int FROM application_activation_jobs) AS jobs,
      (SELECT row_to_json(a) FROM applications a WHERE id=$1) AS application`, [f.appId])).rows[0];
    const before = await state();
    const first = await f.readiness.detail(f.reader, f.appId);
    assert.equal(first.contract, applicationReadinessContract);
    assert.equal(first.application.status, 'requested');
    assert.equal(first.application.activatedAt, null);
    assert.deepEqual(first.prerequisites, { ownerActive: true, requestEligible: true, configurationValid: true,
      recordedOriginProof: { recordedAt: null, matchesCallback: false }, review: null, recordedChecksMet: false });
    assert.equal(first.latestJob, null);
    assert.deepEqual(await f.readiness.detail(f.reader, f.appId), first);
    assert.deepEqual(await state(), before);
    for (const secret of ['never-return-this-dns-challenge', 'never-return-this-provider-subject', 'originChallenge', 'origin_challenge',
      'configurationHash', 'configuration_hash', 'lease_token', 'leaseToken', 'requested_by', 'ownerPersonId', 'redirectUri']) {
      assert.equal(JSON.stringify(first).includes(secret), false, secret);
    }
    await assert.rejects(f.readiness.detail(f.owner, f.appId), rejected(403, 'operator_access_denied'));
    await assert.rejects(f.readiness.detail(f.owner, randomUUID()), rejected(403, 'operator_access_denied'));
    await assert.rejects(f.readiness.detail(f.reader, 'not-an-id'), rejected(404, 'application_not_found'));
    await assert.rejects(f.readiness.detail(f.reader, randomUUID()), rejected(404, 'application_not_found'));
    await manageOperatorRole(pool, f.reader, 'revoke', 'support_reader', 'readiness-reader-revoked');
    await assert.rejects(f.readiness.detail(f.reader, f.appId), rejected(403, 'operator_access_denied'));
    await manageOperatorRole(pool, f.reader, 'grant', 'support_reader', 'readiness-reader-restored');
    await pool.query("UPDATE persons SET status='suspended' WHERE id=$1", [f.reader]);
    await assert.rejects(f.readiness.detail(f.reader, f.appId), rejected(403, 'operator_access_denied'));
  } finally { await close(); }
});

test('real PostgreSQL readiness separates recorded proof, current independent approval, configuration and owner prerequisites', async () => {
  const { pool, close } = await openIsolatedDatabase();
  try {
    const f = await fixture(pool);
    await f.prove();
    assert.equal((await f.readiness.detail(f.reader, f.appId)).prerequisites.recordedOriginProof.matchesCallback, true);
    assert.equal((await f.readiness.detail(f.reader, f.appId)).prerequisites.recordedChecksMet, false);
    await f.approve();
    const approved = await f.readiness.detail(f.reader, f.appId);
    assert.equal(approved.prerequisites.review?.decision, 'approved');
    assert.equal(approved.prerequisites.review?.configurationMatches, true);
    assert.equal(approved.prerequisites.review?.independent, true);
    assert.equal(approved.prerequisites.review?.authorizationCurrent, true);
    // The reserved .invalid callback is deliberately not a live DNS health test.
    assert.equal(approved.prerequisites.recordedChecksMet, true);
    assert.equal(approved.application.status, 'requested');
    assert.equal(approved.latestJob, null);
    await pool.query("UPDATE persons SET status='suspended',status_version=status_version+1 WHERE id=$1", [f.owner]);
    const suspendedOwner = await f.readiness.detail(f.reader, f.appId);
    assert.equal(suspendedOwner.prerequisites.ownerActive, false);
    assert.equal(suspendedOwner.prerequisites.recordedChecksMet, false);
    await pool.query("UPDATE persons SET status='active',status_version=status_version+1 WHERE id=$1", [f.owner]);
    await pool.query("UPDATE applications SET name='Changed after review' WHERE id=$1", [f.appId]);
    const changed = await f.readiness.detail(f.reader, f.appId);
    assert.equal(changed.prerequisites.review?.configurationMatches, false);
    assert.equal(changed.prerequisites.review?.authorizationCurrent, true);
    assert.equal(changed.prerequisites.recordedChecksMet, false);
    await pool.query("UPDATE applications SET logout_uri='https://different.invalid/' WHERE id=$1", [f.appId]);
    assert.equal((await f.readiness.detail(f.reader, f.appId)).prerequisites.configurationValid, false);
    await pool.query("UPDATE applications SET redirect_uri='not a URL' WHERE id=$1", [f.appId]);
    const invalidConfiguration = await f.readiness.detail(f.reader, f.appId);
    assert.equal(invalidConfiguration.prerequisites.configurationValid, false);
    assert.equal(invalidConfiguration.prerequisites.recordedOriginProof.matchesCallback, false);
  } finally { await close(); }
});

test('real PostgreSQL readiness never revives old approval after reviewer role or person generations change', async () => {
  const { pool, close } = await openIsolatedDatabase();
  try {
    const f = await fixture(pool);
    await f.prove();
    const hash = await f.approve();
    await f.jobs.enqueue(f.requester, f.appId, { configurationHash: hash, reviewReference: 'readiness-approval' });
    assert.equal((await f.readiness.detail(f.reader, f.appId)).latestJob?.authorityCurrent, true);
    await manageOperatorRole(pool, f.reviewer, 'revoke', 'application_reviewer', 'readiness-reviewer-revoked');
    let state = await f.readiness.detail(f.reader, f.appId);
    assert.equal(state.prerequisites.review?.authorizationCurrent, false);
    assert.equal(state.latestJob?.authorityCurrent, false);
    await manageOperatorRole(pool, f.reviewer, 'grant', 'application_reviewer', 'readiness-reviewer-regranted');
    state = await f.readiness.detail(f.reader, f.appId);
    assert.equal(state.prerequisites.review?.authorizationCurrent, false);
    assert.equal(state.latestJob?.authorityCurrent, false);
    assert.equal(state.prerequisites.recordedChecksMet, false);
    // Restore the original grant number only in this disposable fixture to test
    // the independent person-generation fence, without changing immutable review.
    await pool.query("UPDATE platform_operator_roles SET grant_version=1 WHERE person_id=$1 AND role='application_reviewer'", [f.reviewer]);
    await pool.query('UPDATE persons SET status_version=status_version+2 WHERE id=$1', [f.reviewer]);
    state = await f.readiness.detail(f.reader, f.appId);
    assert.equal(state.prerequisites.review?.authorizationCurrent, false);
    assert.equal(state.latestJob?.authorityCurrent, false);
  } finally { await close(); }
});

test('real PostgreSQL readiness refuses mismatched recorded proof and historical self-review or unstamped approval', async () => {
  const { pool, close } = await openIsolatedDatabase();
  try {
    const f = await fixture(pool);
    await pool.query(`UPDATE applications SET origin_verified_at=now(),
      origin_verified_host='_accesslobby-verify.unrelated.invalid' WHERE id=$1`, [f.appId]);
    let state = await f.readiness.detail(f.reader, f.appId);
    assert.ok(state.prerequisites.recordedOriginProof.recordedAt);
    assert.equal(state.prerequisites.recordedOriginProof.matchesCallback, false);
    await f.prove();
    await manageOperatorRole(pool, f.owner, 'grant', 'application_reviewer', 'historical-self-review-fixture');
    const detail = await f.reviews.detail(f.reviewer, f.appId);
    // Historical unsafe input is fixture data, never a new public review path.
    await pool.query(`INSERT INTO application_reviews(application_id,reviewer_person_id,decision,reference,configuration_hash,
      reviewer_grant_version,reviewer_person_version) VALUES($1,$2,'approved','historical-self-review',$3,1,0)`,
    [f.appId, f.owner, detail.application.configurationHash]);
    state = await f.readiness.detail(f.reader, f.appId);
    assert.equal(state.prerequisites.review?.authorizationCurrent, true);
    assert.equal(state.prerequisites.review?.independent, false);
    assert.equal(state.prerequisites.recordedChecksMet, false);
    await pool.query("UPDATE applications SET name='Later historical revision' WHERE id=$1", [f.appId]);
    const revision = await f.reviews.detail(f.reviewer, f.appId);
    await pool.query(`INSERT INTO application_reviews(application_id,reviewer_person_id,decision,reference,configuration_hash)
      VALUES($1,$2,'approved','legacy-unstamped-review',$3)`, [f.appId, f.reviewer, revision.application.configurationHash]);
    state = await f.readiness.detail(f.reader, f.appId);
    assert.equal(state.prerequisites.review?.configurationMatches, true);
    assert.equal(state.prerequisites.review?.independent, true);
    assert.equal(state.prerequisites.review?.authorizationCurrent, false);
    assert.equal(state.prerequisites.recordedChecksMet, false);
  } finally { await close(); }
});

test('real PostgreSQL readiness shows exact latest app job state and fences requester/owner/configuration changes', async () => {
  const { pool, close } = await openIsolatedDatabase();
  try {
    const f = await fixture(pool);
    await f.prove();
    const hash = await f.approve();
    const first = await f.jobs.enqueue(f.requester, f.appId, { configurationHash: hash, reviewReference: 'readiness-approval' });
    let state = await f.readiness.detail(f.reader, f.appId);
    assert.equal(state.latestJob?.id, first.job.id);
    assert.equal(state.latestJob?.status, 'queued');
    assert.equal(state.latestJob?.attempt, 0);
    assert.equal(state.latestJob?.configurationMatches, true);
    assert.equal(state.latestJob?.reviewMatches, true);
    assert.equal(state.latestJob?.authorityCurrent, true);
    const lease = await claimActivationJob(pool, first.job.id);
    assert.ok(lease);
    state = await f.readiness.detail(f.reader, f.appId);
    assert.equal(state.latestJob?.status, 'running');
    assert.equal(state.latestJob?.attempt, 1);
    assert.equal(JSON.stringify(state).includes(lease.claimToken), false);
    await failActivationJob(pool, lease, 'activation_dns_unavailable', true);
    state = await f.readiness.detail(f.reader, f.appId);
    assert.equal(state.latestJob?.status, 'failed');
    assert.equal(state.latestJob?.lastError, 'activation_dns_unavailable');
    assert.equal(state.latestJob?.retryable, true);
    await pool.query("UPDATE application_activation_jobs SET last_error='activation_private_unexpected_value' WHERE id=$1", [first.job.id]);
    assert.equal((await f.readiness.detail(f.reader, f.appId)).latestJob?.lastError, 'activation_private_service_unavailable');
    await manageOperatorRole(pool, f.requester, 'revoke', 'application_operator', 'readiness-requester-revoked');
    assert.equal((await f.readiness.detail(f.reader, f.appId)).latestJob?.authorityCurrent, false);
    await manageOperatorRole(pool, f.requester, 'grant', 'application_operator', 'readiness-requester-regranted');
    assert.equal((await f.readiness.detail(f.reader, f.appId)).latestJob?.authorityCurrent, false);
    const second = await f.jobs.enqueue(f.requester, f.appId, { configurationHash: hash, reviewReference: 'readiness-approval' });
    assert.notEqual(second.job.id, first.job.id);
    await pool.query("UPDATE application_activation_jobs SET created_at='2026-11-20T00:00:00Z',updated_at='2026-11-27T00:00:00Z' WHERE id=$1", [first.job.id]);
    await pool.query("UPDATE application_activation_jobs SET created_at='2026-11-21T00:00:00Z',updated_at='2026-11-21T00:00:00Z' WHERE id=$1", [second.job.id]);
    state = await f.readiness.detail(f.reader, f.appId);
    assert.equal(state.latestJob?.id, second.job.id, 'Latest means newest enqueued job, not an older job updated later');
    assert.equal(state.latestJob?.authorityCurrent, true);
    await pool.query('UPDATE persons SET status_version=status_version+2 WHERE id=$1', [f.owner]);
    state = await f.readiness.detail(f.reader, f.appId);
    assert.equal(state.prerequisites.ownerActive, true);
    assert.equal(state.latestJob?.authorityCurrent, false, 'A resumed owner does not restore a previously pinned job');
    await pool.query("UPDATE applications SET name='New configuration' WHERE id=$1", [f.appId]);
    state = await f.readiness.detail(f.reader, f.appId);
    assert.equal(state.latestJob?.configurationMatches, false);
    assert.equal(state.prerequisites.recordedChecksMet, false);
  } finally { await close(); }
});

test('real PostgreSQL readiness handles rejection, cancellation, suspension and active registry facts without claiming usability', async () => {
  const { pool, close } = await openIsolatedDatabase();
  try {
    const f = await fixture(pool);
    const detail = await f.reviews.detail(f.reviewer, f.appId);
    await f.reviews.record(f.reviewer, f.appId, { decision: 'rejected', reference: 'readiness-rejected', configurationHash: detail.application.configurationHash });
    assert.equal((await f.readiness.detail(f.reader, f.appId)).prerequisites.review?.decision, 'rejected');
    for (const status of ['cancelled', 'suspended']) {
      await pool.query('UPDATE applications SET status=$2 WHERE id=$1', [f.appId, status]);
      const state = await f.readiness.detail(f.reader, f.appId);
      assert.equal(state.application.status, status);
      assert.equal(state.prerequisites.requestEligible, false);
      assert.equal(state.prerequisites.recordedChecksMet, false);
    }
    await pool.query(`UPDATE applications SET status='active',trust_class='first_party',activated_at=now(),
      origin_verified_at=now(),origin_verified_host='_accesslobby-verify.readiness.invalid' WHERE id=$1`, [f.appId]);
    const active = await f.readiness.detail(f.reader, f.appId);
    assert.equal(active.application.status, 'active');
    assert.ok(active.application.activatedAt);
    assert.equal(active.prerequisites.requestEligible, false);
    assert.equal(active.prerequisites.recordedChecksMet, false);
    assert.equal(active.latestJob, null, 'Legacy private activation does not invent a successful job');
    for (const invented of ['usable', 'healthy', 'reachable', 'dnsVerified', 'iamVerified']) assert.equal(invented in active, false);
  } finally { await close(); }
});
