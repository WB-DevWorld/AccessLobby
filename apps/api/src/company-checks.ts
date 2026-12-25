import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { AccountSessionsStore } from './account-sessions.js';
import { lockCurrentReviewer } from './application-reviews.js';
import type { AuthenticatedSubject } from './auth.js';
import { currentOperatorAuthentication, lockOperatorClientAuthentication } from './operator-authentication.js';
import { OperatorError, OperatorStore, validOperatorReference } from './operators.js';
import { ExternalIdentityStore } from './external-identities.js';
import { validId } from './organizations.js';
import { endedPermissions } from './sharing-ended.js';

/**
 * CNS-002, rule 10: a company is checked before its apps may ask people for
 * anything. It proves its website through one of its apps, declares its legal
 * name, privacy notice and privacy contact, accepts the terms, and does so
 * again every year. A reviewer outside the company decides.
 */
export const companyChecksContract = 'accesslobby.company-checks.v0.1' as const;
export const companyCheckDays = 365;
/** CNS-007: how long before the year ends the company and the reviewers are reminded. The website shows the company the same period. */
export const companyReminderDays = 60;
/** Draft until a lawyer confirms it. New wording needs a new version, and then every company accepts again. */
export const companyTerms = {
  version: '2026-12-draft-1',
  lines: [
    'We use what AccessLobby gives us only for the purpose each person allowed.',
    'We never use it for selling, advertising, surveillance, training AI models, matching people with other companies’ data, or decisions about credit, jobs, housing or insurance, even with permission.',
    'Our apps are not aimed at children.',
    'When a person stops sharing, we delete what AccessLobby supplied within 30 days, unless the law makes us keep something.',
    'We report a data breach to AccessLobby within 24 hours.',
    'AccessLobby may audit us or suspend our apps.',
  ],
} as const;

export type CompanyCheckState = 'not_started' | 'waiting' | 'not_approved' | 'complete' | 'confirm_again' | 'terms_changed' | 'website_unproven';
const fail = (status: number, code: string): never => { throw new OperatorError(status, code); };
const exactly = (value: unknown, keys: string[]): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).length === keys.length && Object.keys(value).every(key => keys.includes(key));

export interface CompanyCheckInput { legalName: string; website: string; privacyNoticeUrl: string; privacyContact: string }
export function parseCompanyCheck(input: unknown): CompanyCheckInput {
  const invalid = (field: string) => fail(400, `invalid_${field}`);
  if (!exactly(input, ['legalName', 'website', 'privacyNoticeUrl', 'privacyContact', 'acceptedTerms'])) return invalid('company_check');
  const legalName = typeof input.legalName === 'string' ? input.legalName.trim() : '';
  if (legalName.length < 2 || legalName.length > 200 || /[\p{Cc}\p{Cf}\u2028\u2029]/u.test(legalName)) return invalid('legal_name');
  const website = typeof input.website === 'string' ? input.website.trim().toLowerCase() : '';
  if (website.length > 253 || !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/.test(website)) return invalid('website');
  let notice: URL;
  try { notice = new URL(typeof input.privacyNoticeUrl === 'string' ? input.privacyNoticeUrl.trim() : ''); } catch { return invalid('privacy_notice'); }
  if (notice.protocol !== 'https:' || notice.username || notice.password || notice.port || notice.href.length > 500 ||
      (notice.hostname !== website && !notice.hostname.endsWith(`.${website}`))) return invalid('privacy_notice');
  const privacyContact = typeof input.privacyContact === 'string' ? input.privacyContact.trim() : '';
  if (privacyContact.length > 254 || !/^[^\s@<>"'\p{Cc}\p{Cf}]{1,64}@(?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,63}$/u.test(privacyContact)) return invalid('privacy_contact');
  // The company accepts the terms it was shown, not whatever is current by the time it answers.
  if (input.acceptedTerms !== companyTerms.version) return fail(409, 'company_terms_changed');
  return { legalName, website, privacyNoticeUrl: notice.href, privacyContact };
}

/** One of the company's apps has proved this website, or an address under it (ADR 005 domain proof). */
const websiteProven = (check: string) => `EXISTS(SELECT 1 FROM applications w WHERE w.owner_organization_id=${check}.organization_id AND w.origin_verified_at IS NOT NULL
  AND (w.origin_verified_host=${check}.website OR w.origin_verified_host LIKE '%.'||${check}.website))`;
const newestApproved = `NOT EXISTS(SELECT 1 FROM company_checks n WHERE n.organization_id=c.organization_id AND n.status='approved' AND n.version>c.version)`;
/** SQL: the organization's check stands right now. `terms` is a bind parameter holding the current terms version. */
export const companyCheckStands = (organization: string, terms: string) => `EXISTS(SELECT 1 FROM company_checks c WHERE c.organization_id=${organization}
  AND c.status='approved' AND c.confirm_by>clock_timestamp() AND c.terms_version=${terms} AND ${newestApproved} AND ${websiteProven('c')})`;

interface CheckRow {
  id: string; organization_id: string; organization: string; version: number; legal_name: string; website: string; privacy_notice_url: string; privacy_contact: string;
  terms_version: string; submitted_by: string; submitted_at: Date; status: 'requested' | 'approved' | 'rejected'; decided_by: string | null; decided_at: Date | null;
  decision_reference: string | null; confirm_by: Date | null; expired: boolean | null; proven: boolean;
}
const selection = `SELECT c.*,o.name AS organization,c.confirm_by<=clock_timestamp() AS expired,${websiteProven('c')} AS proven
  FROM company_checks c JOIN organizations o ON o.id=c.organization_id`;
const view = (row: CheckRow) => ({ id: row.id, version: row.version, legalName: row.legal_name, website: row.website, websiteProven: row.proven, privacyNoticeUrl: row.privacy_notice_url,
  privacyContact: row.privacy_contact, termsVersion: row.terms_version, submittedAt: row.submitted_at.toISOString(), status: row.status,
  decidedAt: row.decided_at?.toISOString() ?? null, confirmBy: row.confirm_by?.toISOString() ?? null });

/** An approved check keeps standing while a newer one waits or was refused. */
function stateOf(latest: CheckRow | undefined, approved: CheckRow | undefined): CompanyCheckState {
  if (approved && !approved.expired && approved.terms_version === companyTerms.version && approved.proven) return 'complete';
  if (latest?.status === 'requested') return 'waiting';
  if (!approved) return latest ? 'not_approved' : 'not_started';
  return approved.expired ? 'confirm_again' : approved.terms_version !== companyTerms.version ? 'terms_changed' : 'website_unproven';
}

export class CompanyCheckStore extends AccountSessionsStore {
  constructor(private readonly checkPool: Pool, protected readonly operators: OperatorStore) { super(checkPool); }

  protected async transaction<T>(work: (db: PoolClient) => Promise<T>, expiresAt?: number): Promise<T> {
    const db = await this.checkPool.connect();
    try {
      await db.query('BEGIN');
      await db.query("SET LOCAL statement_timeout='5000ms'");
      const result = await work(db);
      await db.query('COMMIT');
      if (expiresAt !== undefined && expiresAt <= Math.floor(Date.now() / 1000)) return fail(401, 'account_session_unauthorized');
      return result;
    } catch (error) { await db.query('ROLLBACK').catch(() => {}); throw error; }
    finally { db.release(); }
  }

  /** Organization, then person: the shared lock order. Anyone else learns nothing about the organization. */
  protected async manager(db: PoolClient, personId: string, actor: AuthenticatedSubject, organizationId: unknown, lock: 'SHARE' | 'UPDATE') {
    const missing = () => fail(404, 'organization_not_found');
    if (!validId(organizationId) || !validId(personId)) return missing();
    const organization = (await db.query<{ id: string; name: string; status: string }>(`SELECT id,name,status FROM organizations WHERE id=$1 FOR ${lock}`, [organizationId])).rows[0];
    const role = await db.query(`SELECT 1 FROM organization_memberships WHERE organization_id=$1 AND person_id=$2 AND status='active'
      AND role IN ('owner','administrator') FOR SHARE`, [organizationId, personId]);
    if (organization?.status !== 'active' || !role.rowCount) return missing();
    await this.person(db, personId, actor, 'share');
    return organization;
  }

  private async read(db: PoolClient, organizationId: string) {
    const rows = (await db.query<CheckRow>(`${selection} WHERE c.organization_id=$1 AND (c.version=(SELECT max(version) FROM company_checks WHERE organization_id=$1)
      OR (c.status='approved' AND ${newestApproved})) ORDER BY c.version DESC`, [organizationId])).rows;
    const latest = rows[0], approved = rows.find(row => row.status === 'approved');
    return { state: stateOf(latest, approved), latest: latest ? view(latest) : null, approved: approved ? view(approved) : null };
  }

  /** The company's page in one call: its check, the terms, and what each of its outside apps asks for. */
  async company(personId: string, actor: AuthenticatedSubject, organizationId: unknown) {
    return this.transaction(async db => {
      const organization = await this.manager(db, personId, actor, organizationId, 'SHARE');
      const check = await this.read(db, organization.id);
      const apps = (await db.query<{ id: string; name: string; host: string | null; requests: object[] }>(`SELECT a.id,a.name,CASE WHEN a.origin_verified_at IS NOT NULL THEN a.origin_verified_host END AS host,
          coalesce((SELECT json_agg(json_build_object('id',r.id,'purposeCode',r.purpose_code,'version',r.version,'purpose',r.purpose,'name',r.name_need,'email',r.email_need,'work',r.work_need,'status',r.status)
            ORDER BY r.purpose_code,r.version DESC) FROM (SELECT * FROM sharing_requests q WHERE q.application_id=a.id AND q.owner_organization_id=a.owner_organization_id
              AND NOT EXISTS(SELECT 1 FROM sharing_requests n WHERE n.application_id=q.application_id AND n.purpose_code=q.purpose_code AND n.version>q.version
                AND (n.status='approved' OR q.status<>'approved')) ORDER BY q.purpose_code,q.version DESC LIMIT 100) r),'[]') AS requests
        FROM applications a WHERE a.owner_organization_id=$1 AND a.trust_class='external' AND a.status IN ('requested','active') ORDER BY a.name,a.id LIMIT 50`, [organization.id])).rows;
      const stops = (await db.query<{ open: number; overdue: number }>(`SELECT count(*)::int AS open,(count(*) FILTER (WHERE t.delete_by<=clock_timestamp()))::int AS overdue
        FROM (${endedPermissions('r.owner_organization_id=$1')}) t WHERE t.confirmed_at IS NULL`, [organization.id])).rows[0]!;
      await this.person(db, personId, actor, 'share');
      return { contract: companyChecksContract, stops, organization: { id: organization.id, name: organization.name }, ...check, terms: companyTerms,
        applications: apps.map(app => ({ id: app.id, name: app.name, provenHost: app.host, requests: app.requests })) };
    }, actor.expiresAt);
  }

  async submit(personId: string, actor: AuthenticatedSubject, organizationId: unknown, input: unknown) {
    const check = parseCompanyCheck(input);
    return this.transaction(async db => {
      const organization = await this.manager(db, personId, actor, organizationId, 'UPDATE');
      const last = (await db.query<{ version: number; status: string }>('SELECT version,status FROM company_checks WHERE organization_id=$1 ORDER BY version DESC LIMIT 1', [organization.id])).rows[0];
      if (last?.status === 'requested') return fail(409, 'company_check_open');
      await db.query(`INSERT INTO company_checks(id,organization_id,version,legal_name,website,privacy_notice_url,privacy_contact,terms_version,terms_text,submitted_by)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`, [randomUUID(), organization.id, (last?.version ?? 0) + 1, check.legalName, check.website, check.privacyNoticeUrl, check.privacyContact,
        companyTerms.version, companyTerms.lines.join('\n'), personId]);
      const saved = await this.read(db, organization.id);
      await this.person(db, personId, actor, 'share');
      return { contract: companyChecksContract, state: saved.state };
    }, actor.expiresAt);
  }

  /** Both review queues in one call: companies, and what their apps ask for. Oldest first. Then checks that end soon with nothing new sent. */
  async queue(actor: string, auth?: AuthenticatedSubject) {
    await this.operators.require(actor, 'read');
    return this.operators.read(actor, async db => {
      const checks = (await db.query<CheckRow>(`${selection} WHERE c.status='requested' ORDER BY c.submitted_at,c.id LIMIT 51`)).rows;
      const requests = (await db.query<{ id: string; application_id: string; app: string; organization_id: string; organization: string; purpose_code: string; version: number; purpose: string;
        name_need: string; email_need: string; work_need: string; needed_reason: string | null; created_at: Date; stands: boolean }>(`SELECT r.id,r.application_id,a.name AS app,o.id AS organization_id,o.name AS organization,
          r.purpose_code,r.version,r.purpose,r.name_need,r.email_need,r.work_need,r.needed_reason,r.created_at,${companyCheckStands('r.owner_organization_id', '$1')} AS stands
        FROM sharing_requests r JOIN applications a ON a.id=r.application_id JOIN organizations o ON o.id=r.owner_organization_id
        WHERE r.status='requested' ORDER BY r.created_at,r.id LIMIT 51`, [companyTerms.version])).rows;
      const ending = (await db.query<{ id: string; name: string; confirm_by: Date }>(`SELECT o.id,o.name,c.confirm_by FROM company_checks c JOIN organizations o ON o.id=c.organization_id AND o.status='active'
        WHERE c.status='approved' AND ${newestApproved} AND c.confirm_by>clock_timestamp() AND c.confirm_by<=clock_timestamp()+make_interval(days=>$1)
          AND NOT EXISTS(SELECT 1 FROM company_checks n WHERE n.organization_id=c.organization_id AND n.status='requested') ORDER BY c.confirm_by,o.id LIMIT 50`, [companyReminderDays])).rows;
      return { contract: companyChecksContract, truncated: checks.length > 50 || requests.length > 50,
        ending: ending.map(row => ({ organization: { id: row.id, name: row.name }, confirmBy: row.confirm_by.toISOString() })),
        checks: checks.slice(0, 50).map(row => ({ ...view(row), organization: { id: row.organization_id, name: row.organization } })),
        requests: requests.slice(0, 50).map(row => ({ id: row.id, application: { id: row.application_id, name: row.app }, organization: { id: row.organization_id, name: row.organization },
          purposeCode: row.purpose_code, version: row.version, purpose: row.purpose, name: row.name_need, email: row.email_need, work: row.work_need, neededReason: row.needed_reason,
          createdAt: row.created_at.toISOString(), companyChecked: row.stands })) };
    }, auth);
  }

  /** Body `{ "decision": "approved" | "rejected", "reference": "<ticket>" }`, by a reviewer with no part in the company. */
  async review(actor: string, id: unknown, input: unknown, auth?: AuthenticatedSubject) {
    if (!exactly(input, ['decision', 'reference']) || (input.decision !== 'approved' && input.decision !== 'rejected') ||
        !validOperatorReference(input.reference)) return fail(400, 'invalid_company_review');
    const { decision, reference } = input;
    await this.operators.require(actor, 'review');
    if (!validId(id)) return fail(404, 'company_check_not_found');
    return this.transaction(async db => {
      await lockOperatorClientAuthentication(db, auth);
      const found = (await db.query<{ organization_id: string }>('SELECT organization_id FROM company_checks WHERE id=$1', [id])).rows[0];
      if (!found) return fail(404, 'company_check_not_found');
      const organization = (await db.query<{ status: string }>('SELECT status FROM organizations WHERE id=$1 FOR UPDATE', [found.organization_id])).rows[0]!;
      const row = (await db.query<CheckRow>(`${selection} WHERE c.id=$1`, [id])).rows[0]!;
      // PID-001's lock order: the company's outside apps before any person.
      await db.query('SELECT 1 FROM external_space_applications WHERE organization_id=$1 ORDER BY application_id FOR UPDATE', [row.organization_id]);
      await lockCurrentReviewer(db, actor, [row.submitted_by]);
      const member = await db.query("SELECT 1 FROM organization_memberships WHERE organization_id=$1 AND person_id=$2 AND status='active'", [row.organization_id, actor]);
      if (row.submitted_by === actor.toLowerCase() || member.rowCount) return fail(403, 'independent_reviewer_required');
      const done = (changed: boolean) => ({ contract: companyChecksContract, id: row.id, status: decision, changed });
      if (row.status === decision && row.decided_by === actor.toLowerCase() && row.decision_reference === reference) return done(false);
      if (row.status !== 'requested') return fail(409, 'company_check_closed');
      if (decision === 'approved' && organization.status !== 'active') return fail(409, 'organization_unavailable');
      if (decision === 'approved' && !row.proven) return fail(409, 'website_unproven');
      if (decision === 'approved' && row.terms_version !== companyTerms.version) return fail(409, 'company_terms_changed');
      await db.query(`UPDATE company_checks SET status=$2,decided_by=$3,decided_at=t.now,decision_reference=$4,
        confirm_by=CASE WHEN $2='approved' THEN t.now+make_interval(days=>$5::int) END FROM (SELECT clock_timestamp() AS now) t WHERE id=$1`, [row.id, decision, actor, reference, companyCheckDays]);
      // Rule 1: from its first approval, all outside apps of this company share one private ID for each person.
      if (decision === 'approved') await new ExternalIdentityStore(this.checkPool).confirmCompanyIn(db, row.organization_id, row.legal_name, reference);
      await db.query(`INSERT INTO operator_audit_events(actor_person_id,action,target_type,target_id,reference) VALUES($1,$2,'organization',$3,$4)`,
        [actor, `operator.company_check_${decision}`, row.organization_id, reference]);
      await currentOperatorAuthentication(db, actor, auth);
      return done(true);
    });
  }
}
