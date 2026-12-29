import { ownerActiveSql } from './organization-suspension.js';
import type { Pool } from 'pg';
import { currentOperatorRole } from './operator-role-status.js';
import { exactApplicationUrl } from './applications.js';
import { applicationConfigurationHash, type ReviewApplicationRow } from './application-reviews.js';
import { OperatorError, OperatorStore } from './operators.js';
import { validId } from './organizations.js';
import { proofHost, verifiableOrigin } from './origin-proof.js';
import type { AuthenticatedSubject } from './auth.js';

export const applicationReadinessContract = 'accesslobby.application-readiness.v0.1' as const;
interface RecordedReview {
  id: string; decision: 'approved' | 'rejected'; configuration_hash: string; reference: string;
  reviewed_at: string; independent: boolean; authorization_current: boolean;
}
interface RecordedJob {
  id: string; status: 'queued' | 'running' | 'succeeded' | 'failed'; attempt: number; max_attempts: number;
  created_at: string; updated_at: string; last_error: string | null; retryable: boolean;
  configuration_hash: string; review_id: string; review_reference: string; authority_current: boolean;
}
interface ReadinessRow extends ReviewApplicationRow {
  owner_active: boolean; activated_at: Date | null;
  latest_review: RecordedReview | null; latest_job: RecordedJob | null;
}
const errorCodes = new Set(['activation_lease_lost', 'activation_configuration_changed', 'activation_review_required',
  'activation_authority_changed', 'activation_requester_unavailable', 'activation_application_unavailable',
  'activation_dns_unavailable', 'activation_iam_configuration_mismatch', 'activation_credential_unavailable',
  'activation_private_service_unavailable', 'activation_attempts_exhausted']);

// Use the same stored URL requirements as request/provisioning. This never
// resolves a hostname, calls IAM, or asserts that a peer can serve requests.
function validConfiguration(app: ReviewApplicationRow): boolean {
  try {
    const callback = new URL(exactApplicationUrl(app.redirect_uri, app.platform, 'callback'));
    const logout = new URL(exactApplicationUrl(app.logout_uri, app.platform, 'logout'));
    if (callback.origin !== logout.origin || (app.platform === 'wordpress' && callback.pathname !== logout.pathname)) return false;
    if (app.backchannel_logout_uri &&
        new URL(exactApplicationUrl(app.backchannel_logout_uri, app.platform, 'backchannel')).origin !== callback.origin) return false;
    return true;
  } catch { return false; }
}

/** A read-only snapshot of recorded prerequisites, never an activation command. */
export class ApplicationReadinessStore {
  constructor(private readonly pool: Pool, private readonly operators: OperatorStore) {}

  async detail(actor: string, appId: string, auth?: AuthenticatedSubject) {
    await this.operators.require(actor, 'read');
    if (!validId(appId)) throw new OperatorError(404, 'application_not_found');
    // One statement gives app, review and latest job the same database snapshot.
    // Explicit projections exclude credentials, provider subjects and job leases.
    return this.operators.read(actor, async db => {
      const result = await db.query<ReadinessRow>(`SELECT a.id,a.client_id,a.name,a.owner_person_id,a.owner_organization_id,
        a.status,a.trust_class,a.platform,a.redirect_uri,a.logout_uri,a.backchannel_logout_uri,a.visibility,a.admission,
        a.origin_challenge,a.origin_verified_at,a.origin_verified_host,a.review_revision,a.activated_at,
        ${ownerActiveSql('a', 'owner')} AS owner_active,
        CASE WHEN r.id IS NULL THEN NULL ELSE json_build_object(
          'id',r.id::text,'decision',r.decision,'configuration_hash',r.configuration_hash,'reference',r.reference,
          'reviewed_at',r.reviewed_at,'independent',r.reviewer_person_id<>a.owner_person_id,
          'authorization_current',COALESCE(reviewer.status='active' AND reviewer.status_version=r.reviewer_person_version
            AND ${currentOperatorRole('reviewer_role')} AND reviewer_role.grant_version=r.reviewer_grant_version,false)) END AS latest_review,
        CASE WHEN j.id IS NULL THEN NULL ELSE json_build_object(
          'id',j.id,'status',j.status,'attempt',j.attempt,'max_attempts',j.max_attempts,
          'created_at',j.created_at,'updated_at',j.updated_at,'last_error',j.last_error,'retryable',j.retryable,
          'configuration_hash',j.configuration_hash,'review_id',j.review_id::text,'review_reference',j.review_reference,
          'authority_current',COALESCE(owner.status='active' AND owner.status_version=j.owner_person_version
            AND requester.status='active' AND requester.status_version=j.requester_person_version
            AND ${currentOperatorRole('requester_role')} AND requester_role.grant_version=j.requester_grant_version
            AND r.id=j.review_id AND reviewer.status='active' AND reviewer.status_version=j.reviewer_person_version
            AND reviewer.status_version=r.reviewer_person_version AND ${currentOperatorRole('reviewer_role')}
            AND reviewer_role.grant_version=j.reviewer_grant_version
            AND reviewer_role.grant_version=r.reviewer_grant_version,false)) END AS latest_job
        FROM applications a JOIN persons owner ON owner.id=a.owner_person_id
        LEFT JOIN LATERAL (SELECT id,decision,configuration_hash,reference,reviewed_at,reviewer_person_id,
          reviewer_person_version,reviewer_grant_version FROM application_reviews
          WHERE application_id=a.id ORDER BY id DESC LIMIT 1) r ON true
        LEFT JOIN persons reviewer ON reviewer.id=r.reviewer_person_id
        LEFT JOIN platform_operator_roles reviewer_role ON reviewer_role.person_id=r.reviewer_person_id
          AND reviewer_role.role='application_reviewer'
        LEFT JOIN LATERAL (SELECT id,status,attempt,max_attempts,created_at,updated_at,last_error,retryable,
          configuration_hash,review_id,review_reference,requested_by,owner_person_version,requester_person_version,
          requester_grant_version,reviewer_person_version,reviewer_grant_version FROM application_activation_jobs
          WHERE application_id=a.id ORDER BY created_at DESC,id DESC LIMIT 1) j ON true
        LEFT JOIN persons requester ON requester.id=j.requested_by
        LEFT JOIN platform_operator_roles requester_role ON requester_role.person_id=j.requested_by
          AND requester_role.role='application_operator'
        WHERE a.id=$1`, [appId]);
      const app = result.rows[0];
      if (!app) throw new OperatorError(404, 'application_not_found');
      const configurationHash = applicationConfigurationHash(app);
      const requestEligible = app.status === 'requested' && app.trust_class === 'unreviewed';
      const configurationValid = validConfiguration(app);
      let matchesCallback = false;
      try { matchesCallback = app.origin_verified_at !== null && verifiableOrigin(app.redirect_uri) &&
        app.origin_verified_host === proofHost(app.redirect_uri); } catch { /* Invalid stored URL has no matching proof. */ }
      const recorded = app.latest_review;
      const review = recorded ? { decision: recorded.decision, reviewedAt: new Date(recorded.reviewed_at).toISOString(),
        configurationMatches: recorded.configuration_hash === configurationHash, independent: recorded.independent,
        authorizationCurrent: recorded.authorization_current } : null;
      const job = app.latest_job;
      return { contract: applicationReadinessContract,
        application: { id: app.id, clientId: app.client_id, name: app.name, status: app.status,
          trustClass: app.trust_class, activatedAt: app.activated_at?.toISOString() ?? null },
        prerequisites: { ownerActive: app.owner_active, requestEligible, configurationValid,
          recordedOriginProof: { recordedAt: app.origin_verified_at?.toISOString() ?? null, matchesCallback }, review,
          recordedChecksMet: requestEligible && app.owner_active && configurationValid && matchesCallback &&
            review?.decision === 'approved' && review.configurationMatches && review.independent && review.authorizationCurrent },
        latestJob: job ? { id: job.id, status: job.status, attempt: job.attempt, maxAttempts: job.max_attempts,
          createdAt: new Date(job.created_at).toISOString(), updatedAt: new Date(job.updated_at).toISOString(),
          lastError: job.last_error === null ? null : errorCodes.has(job.last_error) ? job.last_error : 'activation_private_service_unavailable',
          retryable: job.status === 'failed' && job.retryable && job.attempt < job.max_attempts,
          configurationMatches: job.configuration_hash === configurationHash,
          reviewMatches: !!recorded && recorded.decision === 'approved' && recorded.id === job.review_id &&
            recorded.configuration_hash === job.configuration_hash && recorded.reference === job.review_reference && recorded.independent,
          authorityCurrent: job.authority_current } : null };
    }, auth);
  }
}
