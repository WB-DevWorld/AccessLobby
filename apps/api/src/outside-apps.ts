import type { PoolClient } from 'pg';
import { lockCurrentReviewer, requireApprovedApplicationReview, type ReviewApplicationRow } from './application-reviews.js';
import type { AuthenticatedSubject } from './auth.js';
import { companyChecksContract, companyCheckStands, companyTerms } from './company-checks.js';
import { ExternalIdentityStore } from './external-identities.js';
import { currentOperatorAuthentication, lockOperatorClientAuthentication } from './operator-authentication.js';
import { currentOperatorRole } from './operator-role-status.js';
import { OperatorError, OperatorStore, validOperatorReference } from './operators.js';
import { validId } from './organizations.js';
import { OrganizationSharingStore } from './organization-sharing.js';
import { originProofPresent, proofHost, verifiableOrigin } from './origin-proof.js';
import type { Pool } from 'pg';

/**
 * EXT-003, rule 10: every outside app needs AccessLobby's approval first.
 *
 * 1. `accept`: a reviewer with no part in the company takes a reviewed app in
 *    as an outside app. The company can then be checked and ask for data.
 * 2. `activate`: an application operator opens it, once the company is
 *    checked, its sign-in request is approved and its domain is still proven.
 * `return` gives an accepted app back to the company so it can correct it.
 *
 * Outside apps live only in this database. They get no client in AccessLobby's
 * own sign-in system. Suspending is the ordinary app suspension.
 */
export const outsideAppDecisions = ['accept', 'return', 'activate'] as const;
export type OutsideAppDecision = typeof outsideAppDecisions[number];
export type OutsideAppMissing = 'company_check' | 'sign_in_request' | 'domain_proof';
const fail = (status: number, code: string): never => { throw new OperatorError(status, code); };

interface AppRow extends ReviewApplicationRow { administration_version: string; review_reference: string | null }
interface ListRow { id: string; name: string; client_id: string; status: string; trust_class: string; administration_version: string; host: string | null;
  organization_id: string; organization: string; checked: boolean; asks: boolean; reviewed: boolean }

/** SQL: the newest approved sign-in request of app `a`, made by its present owner. */
const signInApproved = `EXISTS(SELECT 1 FROM sharing_requests r WHERE r.application_id=a.id AND r.purpose_code='sign_in' AND r.status='approved'
  AND r.owner_organization_id=a.owner_organization_id AND NOT EXISTS(SELECT 1 FROM sharing_requests n WHERE n.application_id=r.application_id
    AND n.purpose_code=r.purpose_code AND n.status='approved' AND n.version>r.version))`;
const provenHost = (app: Pick<AppRow, 'redirect_uri' | 'origin_verified_at' | 'origin_verified_host'>) =>
  !!app.origin_verified_at && verifiableOrigin(app.redirect_uri) && app.origin_verified_host === proofHost(app.redirect_uri);

export class OutsideAppStore extends OrganizationSharingStore {
  constructor(private readonly appPool: Pool, operators: OperatorStore, private readonly lookupTxt?: (host: string) => Promise<string[][]>) { super(appPool, operators); }

  /** The review page in one call: companies, requests, late deletions, and the apps themselves. */
  override async queue(actor: string, auth?: AuthenticatedSubject) {
    const waiting = await super.queue(actor, auth);
    const rows = await this.operators.read(actor, async db => (await db.query<ListRow>(`SELECT a.id,a.name,a.client_id,a.status,a.trust_class,a.administration_version,
        CASE WHEN a.origin_verified_at IS NOT NULL THEN a.origin_verified_host END AS host,o.id AS organization_id,o.name AS organization,
        ${companyCheckStands('o.id', '$1')} AS checked,${signInApproved} AS asks,
        coalesce((SELECT r.decision='approved' FROM application_reviews r WHERE r.application_id=a.id ORDER BY r.id DESC LIMIT 1),false) AS reviewed
      FROM applications a JOIN organizations o ON o.id=a.owner_organization_id
      WHERE o.status='active' AND (a.trust_class='external' AND a.status IN ('requested','active') OR a.trust_class='unreviewed' AND a.status='requested')
      ORDER BY a.status='active',a.trust_class='external' DESC,a.name,a.id LIMIT 51`, [companyTerms.version])).rows, auth);
    return { ...waiting, truncated: waiting.truncated || rows.length > 50, apps: rows.slice(0, 50).map(row => ({ id: row.id, name: row.name, clientId: row.client_id,
      version: row.administration_version, organization: { id: row.organization_id, name: row.organization },
      state: row.status === 'active' ? 'active' as const : row.trust_class === 'external' ? 'accepted' as const : 'offered' as const, reviewed: row.reviewed,
      missing: [...(row.checked ? [] : ['company_check' as const]), ...(row.asks ? [] : ['sign_in_request' as const]), ...(row.host ? [] : ['domain_proof' as const])] satisfies OutsideAppMissing[] })) };
  }

  /** Body `{ "decision": "accept" | "return" | "activate", "expectedVersion": "<version>", "reference": "<ticket>" }`. */
  async decideApp(actor: string, id: unknown, input: unknown, auth?: AuthenticatedSubject) {
    const body = input as Record<string, unknown> | null;
    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).sort().join() !== 'decision,expectedVersion,reference' ||
        !outsideAppDecisions.includes(body.decision as OutsideAppDecision) || !validOperatorReference(body.reference) ||
        typeof body.expectedVersion !== 'string' || !/^(0|[1-9]\d{0,17})$/.test(body.expectedVersion)) return fail(400, 'invalid_outside_app_decision');
    const decision = body.decision as OutsideAppDecision, reference = body.reference as string;
    await this.operators.require(actor, decision === 'activate' ? 'activate' : 'review');
    if (!validId(id)) return fail(404, 'application_not_found');
    // Asked before any lock is held: a slow name server must not hold up the app.
    const proof = decision === 'activate' ? await this.domainProof(id) : null;
    return this.transaction(async db => {
      await lockOperatorClientAuthentication(db, auth);
      const app = (await db.query<AppRow>('SELECT * FROM applications WHERE id=$1 FOR UPDATE', [id])).rows[0];
      if (!app) return fail(404, 'application_not_found');
      if (!app.owner_organization_id) return fail(409, 'organization_owner_required');
      const organization = (await db.query<{ status: string }>('SELECT status FROM organizations WHERE id=$1 FOR UPDATE', [app.owner_organization_id])).rows[0]!;
      if (app.administration_version !== body.expectedVersion) return fail(409, 'stale_outside_app_decision');
      const [status, trust] = decision === 'accept' ? ['requested', 'unreviewed'] : ['requested', 'external'];
      if (app.status !== status || app.trust_class !== trust) return fail(409, 'outside_app_unavailable');
      if (organization.status !== 'active') return fail(409, 'organization_unavailable');
      if (decision === 'accept') await this.approvedReview(db, app, actor);
      else await db.query('SELECT 1 FROM persons WHERE id=ANY($1::uuid[]) ORDER BY id FOR SHARE', [[...new Set([actor.toLowerCase(), app.owner_person_id])].sort()]);
      if (decision === 'activate') await this.lockOperator(db, actor); else await lockCurrentReviewer(db, actor, [app.owner_person_id]);
      const member = await db.query("SELECT 1 FROM organization_memberships WHERE organization_id=$1 AND person_id=$2 AND status='active'", [app.owner_organization_id, actor]);
      if (app.owner_person_id === actor.toLowerCase() || member.rowCount) return fail(403, 'independent_reviewer_required');
      if (decision === 'activate') {
        const owner = await db.query("SELECT 1 FROM persons WHERE id=$1 AND status='active'", [app.owner_person_id]);
        if (!owner.rowCount) return fail(409, 'application_owner_unavailable');
        const ready = (await db.query<{ checked: boolean; asks: boolean }>(`SELECT ${companyCheckStands('a.owner_organization_id', '$2')} AS checked,${signInApproved} AS asks
          FROM applications a WHERE a.id=$1`, [app.id, companyTerms.version])).rows[0]!;
        if (!ready.checked) return fail(409, 'company_check_required');
        if (!ready.asks) return fail(409, 'sign_in_request_required');
        if (!provenHost(app) || proof?.host !== proofHost(app.redirect_uri) || proof.challenge !== app.origin_challenge) return fail(409, 'origin_proof_required');
      }
      const saved = (await db.query<{ administration_version: string }>(decision === 'activate'
        ? "UPDATE applications SET status='active',activated_at=clock_timestamp(),review_reference=$2 WHERE id=$1 RETURNING administration_version"
        : 'UPDATE applications SET trust_class=$2 WHERE id=$1 RETURNING administration_version',
      [app.id, decision === 'activate' ? reference : decision === 'accept' ? 'external' : 'unreviewed'])).rows[0]!;
      // PID-001: the app has its private-ID space before anyone can sign in to it.
      if (decision === 'accept') await new ExternalIdentityStore(this.appPool).registerIn(db, app.id);
      const event = { accept: 'application.outside_accepted', return: 'application.outside_returned', activate: 'application.outside_activated' }[decision];
      await db.query('INSERT INTO application_events(application_id,actor_person_id,action) VALUES($1,$2,$3)', [app.id, actor, event]);
      await db.query(`INSERT INTO operator_audit_events(actor_person_id,action,target_type,target_id,reference) VALUES($1,$2,'application',$3,$4)`, [actor, event, app.id, reference]);
      await currentOperatorAuthentication(db, actor, auth);
      return { contract: companyChecksContract, id: app.id, decision, version: saved.administration_version };
    });
  }

  private async domainProof(id: string): Promise<{ host: string; challenge: string } | null> {
    const app = (await this.appPool.query<{ redirect_uri: string; origin_challenge: string }>('SELECT redirect_uri,origin_challenge FROM applications WHERE id=$1', [id])).rows[0];
    if (!app || !verifiableOrigin(app.redirect_uri)) return null;
    const host = proofHost(app.redirect_uri);
    let present: boolean;
    try { present = await originProofPresent(host, app.origin_challenge, this.lookupTxt); } catch { return fail(503, 'origin_proof_unavailable'); }
    return present ? { host, challenge: app.origin_challenge } : null;
  }

  /** The ordinary independent review of the app's addresses, still current. */
  private async approvedReview(db: PoolClient, app: AppRow, actor: string) {
    const latest = (await db.query<{ reference: string }>("SELECT reference FROM application_reviews WHERE application_id=$1 ORDER BY id DESC LIMIT 1", [app.id])).rows[0];
    if (!latest) return fail(409, 'application_review_required');
    try { await requireApprovedApplicationReview(db, app, latest.reference, [actor]); }
    catch (error) {
      if (error instanceof OperatorError || (error as { code?: string }).code) throw error;
      return fail(409, 'application_review_required');
    }
  }

  private async lockOperator(db: PoolClient, actor: string) {
    const held = await db.query(`SELECT 1 FROM platform_operator_roles r JOIN persons p ON p.id=r.person_id WHERE r.person_id=$1 AND r.role='application_operator'
      AND ${currentOperatorRole('r')} AND p.status='active' FOR SHARE OF r`, [actor]);
    if (!held.rowCount) return fail(403, 'operator_access_denied');
  }
}
