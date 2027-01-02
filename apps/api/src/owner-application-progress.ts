import type { Pool, PoolClient } from 'pg';
import { currentOperatorRole } from './operator-role-status.js';
import type { AuthenticatedSubject } from './auth.js';
import { ApplicationError, exactApplicationUrl } from './applications.js';
import { applicationConfigurationHash, type ReviewApplicationRow, type ReviewReason } from './application-reviews.js';
import { authenticateApplicationOwnerRead, lockApplicationOwnerReadClient } from './application-owner-read.js';
import { keysToReplace } from './application-keys.js';
import { validId } from './organizations.js';
import { proofHost, verifiableOrigin } from './origin-proof.js';
import { lockApplicationManager, managedApplicationPredicate } from './application-managers.js';

export const ownerApplicationProgressContract = 'accesslobby.owner-application-progress.v0.1' as const;
interface Review { decision: 'approved' | 'rejected'; configuration_hash: string; independent: boolean; authorization_current: boolean; reason: ReviewReason | null }
interface Job { status: 'queued' | 'running' | 'failed' | 'succeeded'; configuration_hash: string; review_matches: boolean; authority_current: boolean }
interface ProgressRow extends ReviewApplicationRow { review: Review | null; job: Job | null }

export type ApplicationPhase = 'active' | 'suspended' | 'cancelled' | 'operator_required' | 'domain_required' | 'review_required' | 'review_rejected' |
  'ready_for_operator' | 'activation_queued' | 'activation_running' | 'activation_attention';

/** Where a request stands now, from stored records. With `manager`, only an app that person manages, and its row is locked. */
export async function applicationProgress(db: Pool | PoolClient, appId: string, manager?: string) {
  const row = (await db.query<ProgressRow>(`SELECT a.*,
        CASE WHEN r.id IS NULL THEN NULL ELSE json_build_object('decision',r.decision,'reason',r.reason,
          'configuration_hash',r.configuration_hash,'independent',r.reviewer_person_id<>a.owner_person_id,
          'authorization_current',COALESCE(reviewer.status='active' AND reviewer.status_version=r.reviewer_person_version
            AND ${currentOperatorRole('rr')} AND rr.grant_version=r.reviewer_grant_version,false)) END AS review,
        CASE WHEN j.id IS NULL THEN NULL ELSE json_build_object('status',j.status,'configuration_hash',j.configuration_hash,
          'review_matches',COALESCE(r.id=j.review_id AND r.reference=j.review_reference AND r.decision='approved',false),
          'authority_current',COALESCE(owner.status='active' AND owner.status_version=j.owner_person_version
            AND requester.status='active' AND requester.status_version=j.requester_person_version
            AND ${currentOperatorRole('ar')} AND ar.grant_version=j.requester_grant_version
            AND reviewer.status='active' AND reviewer.status_version=j.reviewer_person_version
            AND reviewer.status_version=r.reviewer_person_version AND ${currentOperatorRole('rr')}
            AND rr.grant_version=j.reviewer_grant_version AND rr.grant_version=r.reviewer_grant_version,false)) END AS job
        FROM applications a JOIN persons owner ON owner.id=a.owner_person_id
        LEFT JOIN LATERAL (SELECT id,decision,reference,reason,configuration_hash,reviewer_person_id,
          reviewer_person_version,reviewer_grant_version FROM application_reviews WHERE application_id=a.id ORDER BY id DESC LIMIT 1) r ON true
        LEFT JOIN persons reviewer ON reviewer.id=r.reviewer_person_id
        LEFT JOIN platform_operator_roles rr ON rr.person_id=reviewer.id AND rr.role='application_reviewer'
        LEFT JOIN LATERAL (SELECT id,status,configuration_hash,review_id,review_reference,requested_by,
          owner_person_version,requester_person_version,requester_grant_version,reviewer_person_version,reviewer_grant_version
          FROM application_activation_jobs WHERE application_id=a.id ORDER BY created_at DESC,id DESC LIMIT 1) j ON true
        LEFT JOIN persons requester ON requester.id=j.requested_by
        LEFT JOIN platform_operator_roles ar ON ar.person_id=requester.id AND ar.role='application_operator'
        WHERE a.id=$1 ${manager ? `AND ${managedApplicationPredicate('a', '$2')} FOR SHARE OF a` : ''}`, manager ? [appId, manager] : [appId])).rows[0];
  if (!row) return null;
  const hash = applicationConfigurationHash(row);
  let proofMatches = false, configurationValid = false;
  try {
    const callback = new URL(exactApplicationUrl(row.redirect_uri, row.platform, 'callback'));
    proofMatches = row.origin_verified_at !== null && verifiableOrigin(row.redirect_uri) && row.origin_verified_host === proofHost(row.redirect_uri);
    const logout = new URL(exactApplicationUrl(row.logout_uri, row.platform, 'logout'));
    configurationValid = callback.origin === logout.origin && (row.platform !== 'wordpress' || callback.pathname === logout.pathname) &&
      (!row.backchannel_logout_uri || new URL(exactApplicationUrl(row.backchannel_logout_uri, row.platform, 'backchannel')).origin === callback.origin);
  } catch { /* Invalid stored configuration cannot be a current recorded proof. */ }
  const review = row.review ? { recordedDecision: row.review.decision,
    configurationMatches: row.review.configuration_hash === hash,
    independent: row.review.independent, authorizationCurrent: row.review.authorization_current, reason: row.review.reason } : null;
  const approvalCurrent = review?.recordedDecision === 'approved' && review.configurationMatches && review.independent && review.authorizationCurrent;
  const activation = row.job ? { state: row.job.status, configurationMatches: row.job.configuration_hash === hash,
    current: row.job.configuration_hash === hash && row.job.review_matches && row.job.authority_current && approvalCurrent } : null;
  let phase: ApplicationPhase;
  if (row.status === 'cancelled') phase = 'cancelled';
  else if (row.status === 'suspended') phase = 'suspended';
  else if (!configurationValid) phase = 'operator_required';
  else if (row.status === 'active' && row.trust_class === 'first_party') phase = 'active';
  else if (row.status !== 'requested' || row.trust_class !== 'unreviewed') phase = 'operator_required';
  else if (review?.recordedDecision === 'rejected' && review.configurationMatches) phase = 'review_rejected';
  else if (!proofMatches) phase = 'domain_required';
  else if (!approvalCurrent) phase = 'review_required';
  else if (!activation || !activation.current) phase = 'ready_for_operator';
  else if (activation.state === 'queued') phase = 'activation_queued';
  else if (activation.state === 'running') phase = 'activation_running';
  else phase = 'activation_attention';
  return { row, hash, phase, proofMatches, configurationValid, review, approvalCurrent, activation };
}

/** Owner-safe stored progress only. This never queries DNS/IAM or runs a worker. */
export class OwnerApplicationProgressStore {
  constructor(private readonly pool: Pool) {}

  async detail(owner: string, appId: string, actor: AuthenticatedSubject) {
    if (!validId(owner) || !validId(appId)) throw new ApplicationError(404, 'application_not_found');
    const db = await this.pool.connect();
    try {
      await db.query('BEGIN');
      await db.query("SET LOCAL statement_timeout='5000ms'");
      await lockApplicationOwnerReadClient(db, actor);
      const progress = await applicationProgress(db, appId, owner);
      if (!progress || !await lockApplicationManager(db, progress.row, owner)) throw new ApplicationError(404, 'application_not_found');
      await authenticateApplicationOwnerRead(db, owner, actor);
      const { row, hash, phase, proofMatches, configurationValid, review, approvalCurrent, activation } = progress;
      const response = { contract: ownerApplicationProgressContract, applicationId: row.id, configurationHash: hash,
        registryStatus: row.status, phase, configurationValid, recordedProof: { recordedAt: row.origin_verified_at?.toISOString() ?? null, matchesCurrentCallback: proofMatches },
        review, approvalCurrent, activation,
        canManageEntry: row.status === 'active' && row.trust_class === 'first_party' && row.admission === 'grant_required',
        keysToReplace: await keysToReplace(db, row.id), freshDnsChecked: false, consumerUsabilityChecked: false };
      await authenticateApplicationOwnerRead(db, owner, actor);
      await db.query('COMMIT');
      return response;
    } catch (error) { await db.query('ROLLBACK'); throw error; }
    finally { db.release(); }
  }
}
