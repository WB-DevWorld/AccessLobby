import { createHash, randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { AccountSessionsStore } from './account-sessions.js';
import { lockApplicationManager } from './application-managers.js';
import { lockApplicationOwnerReadClient } from './application-owner-read.js';
import { lockCurrentReviewer } from './application-reviews.js';
import type { AuthenticatedSubject } from './auth.js';
import { companyCheckStands, companyTerms } from './company-checks.js';
import { requestAppSignOut } from './external-session-endings.js';
import { currentOperatorAuthentication, lockOperatorClientAuthentication } from './operator-authentication.js';
import { OperatorError, OperatorStore, validOperatorReference } from './operators.js';
import { validId } from './organizations.js';
import { workDetailsStand } from './organization-sharing-sql.js';
import { deletionDays, endedPermissions } from './sharing-ended.js';

/**
 * CNS-001. What outside companies may ask people to share, built to the owner's
 * privacy and consent rules (PRV-001). No route uses this yet, and the database
 * refuses to activate an external app, so nothing can be shared through it
 * until the owner opens AccessLobby to outside companies.
 */
export interface SharingLimits { confirmAgainDays: number; unusedDays: number }
/** Rule 7. Settings, not constants: a lawyer still has to confirm the periods. */
export const defaultSharingLimits: SharingLimits = { confirmAgainDays: 365, unusedDays: 180 };

export const sharingPermissionsContract = 'accesslobby.sharing-permissions.v0.1' as const;
/** Off unless set to exactly `true`. No deployment file sets it, so opening is always a reviewed change. */
export const outsideAppsEnabled = (value = process.env.OUTSIDE_APPS_ENABLED) => value === 'true';

export type Need = 'none' | 'optional' | 'needed';
export interface SharingRequestInput { purposeCode: string; purpose: string; name: Need; email: Need; work: Need; neededReason: string | null }
/** `allowed` is the only state in which anything may leave AccessLobby. */
export type SharingState = 'allowed' | 'not_asked' | 'refused' | 'withdrawn' | 'request_changed' | 'confirm_again' | 'app_unavailable' | 'organization_ended';

const fail = (status: number, code: string): never => { throw new OperatorError(status, code); };
const exactly = (value: unknown, keys: string[]): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).length === keys.length && Object.keys(value).every(key => keys.includes(key));
const needs = (value: unknown): value is Need => value === 'none' || value === 'optional' || value === 'needed';
const plain = (value: unknown, minimum: number, maximum: number) => {
  const text = typeof value === 'string' ? value.trim() : '';
  return text.length >= minimum && text.length <= maximum && !/[\p{Cc}\p{Cf}\u2028\u2029]/u.test(text) ? text : null;
};
const purposeCode = (value: unknown): value is string => typeof value === 'string' && /^[a-z][a-z0-9_]{1,39}$/.test(value);

export function parseSharingRequest(input: unknown): SharingRequestInput {
  const invalid = () => fail(400, 'invalid_sharing_request');
  if (!exactly(input, ['purposeCode', 'purpose', 'name', 'email', 'work', 'neededReason'])) return invalid();
  const purpose = plain(input.purpose, 10, 300), needed = input.name === 'needed' || input.email === 'needed' || input.work === 'needed';
  const neededReason = input.neededReason === null ? null : plain(input.neededReason, 10, 500);
  if (!purposeCode(input.purposeCode) || !purpose || !needs(input.name) || !needs(input.email) || !needs(input.work) || needed !== (neededReason !== null) ||
      (input.neededReason !== null && !neededReason)) return invalid();
  return { purposeCode: input.purposeCode, purpose, name: input.name, email: input.email, work: input.work, neededReason };
}

export interface WordingFacts { company: string; app: string; website: string; purpose: string; name: Need; email: Need; work?: Need; sharedWith?: string[] }
/** Rule 5. AccessLobby writes the permission screen; a company supplies only its purpose. */
export function permissionWording(facts: WordingFacts, limits: SharingLimits): string {
  const item = (label: string, need: Need) => need === 'none' ? [] :
    [`${label} (${need === 'needed' ? 'needed to use this app' : 'optional: you can sign in without it'})`];
  const items = [...item('Your name', facts.name), ...item('Your email address', facts.email),
    ...item('Your work details: the name of one organization you choose, and your role in it', facts.work ?? 'none')];
  return [
    `${facts.company} asks for your permission for ${facts.app} (${facts.website}).`,
    `Purpose, in the company’s words: ${facts.purpose}`,
    'It receives a private ID made only for it. This ID does not show who you are in other companies’ apps.',
    // Rule 1: the person is told when the same company's other apps get the same ID.
    ...(facts.sharedWith?.length ? [`These other apps of the same company get the same private ID: ${facts.sharedWith.join(', ')}.`] : []),
    ...(items.length ? [`It also asks for: ${items.join('; ')}.`,
      `AccessLobby asks you again about these after ${limits.confirmAgainDays} days, or after ${limits.unusedDays} days without use.`] : ['It asks for nothing else.']),
    'If your AccessLobby account becomes inactive, the company learns that, but never why.',
    `You can stop this at any time in your AccessLobby account. The company must then delete what AccessLobby gave it within ${deletionDays} days, unless the law makes it keep something. Orders and other records made inside the app belong to the company.`,
    'This is not permission for marketing.',
  ].join('\n');
}
export const wordingHash = (wording: string) => createHash('sha256').update(wording, 'utf8').digest('hex');

interface RequestRow {
  id: string; application_id: string; purpose_code: string; version: number; purpose: string; name_need: Need; email_need: Need; work_need: Need;
  company: string; privacy_notice_url: string; app: string; redirect_uri: string;
}
/** The newest approved request of an app that may really ask: external, active, and still owned by the same active organization. */
export const currentRequest = `SELECT r.id,r.application_id,r.purpose_code,r.version,r.purpose,r.name_need,r.email_need,r.work_need,k.legal_name AS company,k.privacy_notice_url,a.name AS app,a.redirect_uri
  FROM sharing_requests r JOIN applications a ON a.id=r.application_id JOIN organizations o ON o.id=r.owner_organization_id
  JOIN company_checks k ON k.organization_id=o.id AND k.status='approved' AND NOT EXISTS(SELECT 1 FROM company_checks l WHERE l.organization_id=k.organization_id AND l.status='approved' AND l.version>k.version)
  WHERE r.application_id=$1 AND r.purpose_code=$2 AND r.status='approved' AND a.status='active' AND a.trust_class='external'
    AND a.owner_organization_id=r.owner_organization_id AND o.status='active' AND ${companyCheckStands('o.id', '$3')}
    AND NOT EXISTS (SELECT 1 FROM sharing_requests n WHERE n.application_id=r.application_id AND n.purpose_code=r.purpose_code
      AND n.status='approved' AND n.version>r.version)`;

/** The live state of decision `d`, worked out on every read. `limit` binds the unused days, `terms` the current company terms. */
const decisionState = (limit: string, terms: string) => `CASE
  WHEN d.choice<>'allowed' THEN d.choice
  WHEN NOT EXISTS(SELECT 1 FROM applications a JOIN organizations o ON o.id=a.owner_organization_id
    WHERE a.id=d.application_id AND a.status='active' AND a.trust_class='external' AND o.status='active' AND ${companyCheckStands('o.id', terms)}) THEN 'app_unavailable'
  WHEN NOT EXISTS(SELECT 1 FROM sharing_requests r JOIN applications a ON a.id=r.application_id WHERE r.id=d.request_id AND r.owner_organization_id=a.owner_organization_id
    AND NOT EXISTS(SELECT 1 FROM sharing_requests n WHERE n.application_id=r.application_id AND n.purpose_code=r.purpose_code
      AND n.status='approved' AND n.version>r.version)) THEN 'request_changed'
  WHEN EXISTS(SELECT 1 FROM sharing_requests r WHERE r.id=d.request_id AND r.work_need='needed') AND NOT ${workDetailsStand('d.share_organization_id', 'd.person_id', 'd.request_id')} THEN 'organization_ended'
  WHEN d.ask_again_at IS NOT NULL AND (d.ask_again_at<=clock_timestamp() OR
    greatest(d.decided_at,(SELECT u.last_used_at FROM sharing_uses u WHERE u.person_id=d.person_id AND u.application_id=d.application_id AND u.purpose_code=d.purpose_code))
      <=clock_timestamp()-make_interval(days=>${limit}::int)) THEN 'confirm_again'
  ELSE 'allowed' END`;
const latest = `NOT EXISTS(SELECT 1 FROM sharing_decisions n WHERE n.person_id=d.person_id AND n.application_id=d.application_id
  AND n.purpose_code=d.purpose_code AND n.version>d.version)`;

/** The company knows the organization by the workspace reference that the organization gave it, never by an AccessLobby ID. */
export interface WorkDetails { organization: string; role: string; workspace: string }
interface DecisionRow { request_id: string; version: number; choice: string; share_name: boolean; share_email: boolean; share_organization_id: string | null; wording: string; language: string; state: SharingState }

export class SharingPermissionStore extends AccountSessionsStore {
  constructor(private readonly sharingPool: Pool, private readonly operators: OperatorStore, private readonly limits: SharingLimits = defaultSharingLimits) {
    super(sharingPool);
    for (const days of [limits.confirmAgainDays, limits.unusedDays]) {
      if (!Number.isSafeInteger(days) || days < 1 || days > 366) throw new Error('Sharing limits must be 1 to 366 days');
    }
  }

  private async transaction<T>(work: (db: PoolClient) => Promise<T>, expiresAt?: number): Promise<T> {
    const db = await this.sharingPool.connect();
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

  /** An owner or administrator of the company that owns the app sends a request, or a new version of it. */
  async propose(personId: string, actor: AuthenticatedSubject, applicationId: unknown, input: unknown) {
    const request = parseSharingRequest(input);
    if (!validId(applicationId)) return fail(404, 'application_not_found');
    return this.transaction(async db => {
      await lockApplicationOwnerReadClient(db, actor);
      const app = (await db.query<{ id: string; trust_class: string; status: string; owner_person_id: string; owner_organization_id: string | null }>(
        'SELECT id,trust_class,status,owner_person_id,owner_organization_id FROM applications WHERE id=$1 FOR UPDATE', [applicationId])).rows[0];
      if (!app || !await lockApplicationManager(db, app, personId)) return fail(404, 'application_not_found');
      await this.person(db, personId, actor, 'share');
      // AccessLobby's own family of apps asks no permission; an outside app must belong to a company.
      if (app.trust_class !== 'external' || (app.status !== 'requested' && app.status !== 'active')) return fail(409, 'sharing_not_available');
      if (!app.owner_organization_id) return fail(409, 'organization_owner_required');
      const last = (await db.query<{ version: number; status: string }>(`SELECT version,status FROM sharing_requests
        WHERE application_id=$1 AND purpose_code=$2 ORDER BY version DESC LIMIT 1`, [app.id, request.purposeCode])).rows[0];
      if (last?.status === 'requested') return fail(409, 'sharing_request_open');
      const id = randomUUID(), version = (last?.version ?? 0) + 1;
      await db.query(`INSERT INTO sharing_requests(id,application_id,owner_organization_id,purpose_code,version,purpose,name_need,email_need,work_need,needed_reason,created_by)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`, [id, app.id, app.owner_organization_id, request.purposeCode, version, request.purpose,
        request.name, request.email, request.work, request.neededReason, personId]);
      return { contract: sharingPermissionsContract, id, version, status: 'requested' as const };
    }, actor.expiresAt);
  }

  /** Body `{ "decision": "approved" | "rejected", "reference": "<ticket>" }`, by a reviewer outside the company. */
  async review(actor: string, id: unknown, input: unknown, auth?: AuthenticatedSubject) {
    if (!exactly(input, ['decision', 'reference']) || (input.decision !== 'approved' && input.decision !== 'rejected') ||
        !validOperatorReference(input.reference)) return fail(400, 'invalid_sharing_review');
    const { decision, reference } = input;
    await this.operators.require(actor, 'review');
    if (!validId(id)) return fail(404, 'sharing_request_not_found');
    return this.transaction(async db => {
      await lockOperatorClientAuthentication(db, auth);
      const found = (await db.query<{ application_id: string }>('SELECT application_id FROM sharing_requests WHERE id=$1', [id])).rows[0];
      if (!found) return fail(404, 'sharing_request_not_found');
      const app = (await db.query<{ trust_class: string; owner_organization_id: string | null }>(
        'SELECT trust_class,owner_organization_id FROM applications WHERE id=$1 FOR SHARE', [found.application_id])).rows[0]!;
      const row = (await db.query<{ id: string; status: string; owner_organization_id: string; created_by: string; decided_by: string | null; decision_reference: string | null }>(
        'SELECT id,status,owner_organization_id,created_by,decided_by,decision_reference FROM sharing_requests WHERE id=$1 FOR UPDATE', [id])).rows[0]!;
      await db.query('SELECT 1 FROM organizations WHERE id=$1 FOR SHARE', [row.owner_organization_id]);
      await lockCurrentReviewer(db, actor, [row.created_by]);
      const member = await db.query("SELECT 1 FROM organization_memberships WHERE organization_id=$1 AND person_id=$2 AND status='active'", [row.owner_organization_id, actor]);
      if (row.created_by === actor.toLowerCase() || member.rowCount) return fail(403, 'independent_reviewer_required');
      if (row.status === decision && row.decided_by === actor.toLowerCase() && row.decision_reference === reference) return { contract: sharingPermissionsContract, id: row.id, status: decision, changed: false };
      if (row.status !== 'requested') return fail(409, 'sharing_request_closed');
      if (decision === 'approved' && (app.trust_class !== 'external' || app.owner_organization_id !== row.owner_organization_id)) return fail(409, 'sharing_not_available');
      await db.query('UPDATE sharing_requests SET status=$2,decided_by=$3,decided_at=clock_timestamp(),decision_reference=$4 WHERE id=$1', [row.id, decision, actor, reference]);
      await db.query(`INSERT INTO operator_audit_events(actor_person_id,action,target_type,target_id,reference) VALUES($1,$2,'application',$3,$4)`,
        [actor, `application.sharing_${decision}`, found.application_id, reference]);
      await currentOperatorAuthentication(db, actor, auth);
      return { contract: sharingPermissionsContract, id: row.id, status: decision, changed: true };
    });
  }

  private async current(db: PoolClient, applicationId: unknown, code: unknown) {
    if (!validId(applicationId) || !purposeCode(code)) return fail(404, 'sharing_request_not_found');
    // The app row is locked first, as everywhere, so it cannot be suspended or change owner meanwhile.
    await db.query('SELECT 1 FROM applications WHERE id=$1 FOR SHARE', [applicationId]);
    const row = (await db.query<RequestRow>(currentRequest, [applicationId, code, companyTerms.version])).rows[0];
    if (!row) return fail(404, 'sharing_request_not_found');
    const sharedWith = (await db.query<{ name: string }>(`SELECT a.name FROM external_space_applications mine JOIN external_space_applications other ON other.space_id=mine.space_id
      AND other.application_id<>mine.application_id JOIN applications a ON a.id=other.application_id WHERE mine.application_id=$1 ORDER BY a.name,a.id`, [applicationId])).rows.map(app => app.name);
    const wording = permissionWording({ company: row.company, app: row.app, website: new URL(row.redirect_uri).hostname,
      purpose: row.purpose, name: row.name_need, email: row.email_need, work: row.work_need, sharedWith }, this.limits);
    return { row, wording };
  }

  private async last(db: PoolClient, personId: string, applicationId: string, code: string) {
    return (await db.query<DecisionRow>(`SELECT d.request_id,d.version,d.choice,d.share_name,d.share_email,d.share_organization_id,d.wording,d.language,${decisionState('$4', '$5')} AS state
      FROM sharing_decisions d WHERE d.person_id=$1 AND d.application_id=$2 AND d.purpose_code=$3 ORDER BY d.version DESC LIMIT 1`,
      [personId, applicationId, code, this.limits.unusedDays, companyTerms.version])).rows[0];
  }

  /** What the permission screen shows. Nothing is chosen in advance. */
  async screen(personId: string, actor: AuthenticatedSubject, applicationId: unknown, code: unknown) {
    return this.transaction(async db => {
      const { row, wording } = await this.current(db, applicationId, code);
      await this.person(db, personId, actor, 'share');
      const state: SharingState = (await this.last(db, personId, row.application_id, row.purpose_code))?.state ?? 'not_asked';
      // Rule 3: only organizations of this person that allowed exactly this request can be picked.
      const organizations = row.work_need === 'none' ? [] : (await db.query<{ id: string; name: string; role: string }>(`SELECT o.id,o.name,m.role FROM organization_memberships m
        JOIN organizations o ON o.id=m.organization_id WHERE m.person_id=$1 AND ${workDetailsStand('o.id', '$1', '$2')} ORDER BY o.name,o.id LIMIT 50`, [personId, row.id])).rows;
      return { contract: sharingPermissionsContract, applicationId: row.application_id, purposeCode: row.purpose_code, company: row.company, privacyNoticeUrl: row.privacy_notice_url, app: row.app,
        requestId: row.id, language: 'en', wording, wordingHash: wordingHash(wording), name: row.name_need, email: row.email_need, work: row.work_need, organizations, state };
    }, actor.expiresAt);
  }

  /** The person's answer to exactly the wording they saw. A changed screen is refused, never assumed. */
  async decide(personId: string, actor: AuthenticatedSubject, applicationId: unknown, code: unknown, input: unknown) {
    if (!exactly(input, ['requestId', 'wordingHash', 'choice', 'name', 'email', 'organizationId']) || (input.choice !== 'allowed' && input.choice !== 'refused') ||
        typeof input.name !== 'boolean' || typeof input.email !== 'boolean' || (input.organizationId !== null && !validId(input.organizationId)) ||
        (input.choice === 'refused' && (input.name || input.email || input.organizationId !== null))) return fail(400, 'invalid_sharing_decision');
    const { choice, name, email } = input, organizationId = input.organizationId === null ? null : (input.organizationId as string).toLowerCase();
    return this.transaction(async db => {
      const { row, wording } = await this.current(db, applicationId, code);
      await this.person(db, personId, actor, 'update');
      if (input.requestId !== row.id || input.wordingHash !== wordingHash(wording)) return fail(409, 'sharing_request_changed');
      if ((name && row.name_need === 'none') || (email && row.email_need === 'none') || (organizationId && row.work_need === 'none')) return fail(400, 'invalid_sharing_decision');
      if (choice === 'allowed' && ((row.name_need === 'needed' && !name) || (row.email_need === 'needed' && !email) || (row.work_need === 'needed' && !organizationId))) return fail(400, 'needed_item_missing');
      if (organizationId && !(await db.query<{ stands: boolean }>(`SELECT ${workDetailsStand('$1::uuid', '$2::uuid', '$3::uuid')} AS stands`,
        [organizationId, personId, row.id])).rows[0]!.stands) return fail(409, 'organization_not_allowed');
      const last = await this.last(db, personId, row.application_id, row.purpose_code);
      if (last && last.request_id === row.id && last.state === choice && last.share_name === name && last.share_email === email && last.share_organization_id === organizationId) return { contract: sharingPermissionsContract, state: choice as SharingState, changed: false };
      await this.record(db, personId, row, choice, name, email, organizationId, wording, 'en', (last?.version ?? 0) + 1);
      if (choice === 'refused' && last?.choice === 'allowed') await requestAppSignOut(db, personId, row.application_id);
      await this.person(db, personId, actor, 'update');
      return { contract: sharingPermissionsContract, state: choice as SharingState, changed: true };
    }, actor.expiresAt);
  }

  private async record(db: PoolClient, personId: string, request: { id: string; application_id: string; purpose_code: string },
    choice: 'allowed' | 'refused' | 'withdrawn', name: boolean, email: boolean, organizationId: string | null, wording: string, language: string, version: number) {
    await db.query(`INSERT INTO sharing_decisions(person_id,application_id,purpose_code,version,request_id,choice,share_name,share_email,wording,language,decided_at,ask_again_at,share_organization_id)
      SELECT $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,t.now,CASE WHEN $7::boolean OR $8::boolean OR $12::uuid IS NOT NULL THEN t.now+make_interval(days=>$11::int) END,$12::uuid FROM (SELECT clock_timestamp() AS now) t`,
      [personId, request.application_id, request.purpose_code, version, request.id, choice, name, email, wording, language, this.limits.confirmAgainDays, organizationId]);
  }

  /** Rule 8. Stopping always works, also when the app or its company is suspended or has changed. */
  async withdraw(personId: string, actor: AuthenticatedSubject, applicationId: unknown, code: unknown) {
    if (!validId(applicationId) || !purposeCode(code)) return fail(404, 'sharing_permission_not_found');
    return this.transaction(async db => {
      await db.query('SELECT 1 FROM applications WHERE id=$1 FOR SHARE', [applicationId]);
      await this.person(db, personId, actor, 'update');
      const last = await this.last(db, personId, applicationId, code);
      if (!last) return fail(404, 'sharing_permission_not_found');
      if (last.choice !== 'allowed') return { contract: sharingPermissionsContract, state: last.state, changed: false };
      await this.record(db, personId, { id: last.request_id, application_id: applicationId, purpose_code: code }, 'withdrawn', false, false, null,
        last.wording, last.language, last.version + 1);
      await requestAppSignOut(db, personId, applicationId);
      await this.person(db, personId, actor, 'update');
      return { contract: sharingPermissionsContract, state: 'withdrawn' as const, changed: true };
    }, actor.expiresAt);
  }

  /** The person's own list: the latest decision for each app and purpose. */
  async mine(personId: string, actor: AuthenticatedSubject) {
    return this.transaction(async db => {
      await this.person(db, personId, actor, 'share');
      const rows = (await db.query<{ application_id: string; app: string; company: string; purpose_code: string; purpose: string; share_name: boolean; share_email: boolean;
        state: SharingState; decided_at: Date; ask_again_at: Date | null; privacy_contact: string | null; delete_by: Date | null; confirmed_at: Date | null; organization: string | null }>(`SELECT d.application_id,a.name AS app,o.name AS company,d.purpose_code,r.purpose,d.share_name,d.share_email,
          ${decisionState('$2', '$3')} AS state,d.decided_at,d.ask_again_at,(SELECT k.privacy_contact FROM company_checks k WHERE k.organization_id=o.id AND k.status='approved' ORDER BY k.version DESC LIMIT 1) AS privacy_contact,
          t.delete_by,t.confirmed_at,(SELECT w.name FROM organizations w WHERE w.id=d.share_organization_id) AS organization FROM sharing_decisions d JOIN sharing_requests r ON r.id=d.request_id
          JOIN applications a ON a.id=d.application_id JOIN organizations o ON o.id=r.owner_organization_id
          LEFT JOIN (${endedPermissions('d.person_id=$1')}) t ON t.everything AND t.application_id=d.application_id AND t.purpose_code=d.purpose_code AND d.choice<>'allowed'
          WHERE d.person_id=$1 AND ${latest} ORDER BY d.decided_at DESC,d.application_id,d.purpose_code LIMIT 201`, [personId, this.limits.unusedDays, companyTerms.version])).rows;
      await this.person(db, personId, actor, 'share');
      return { contract: sharingPermissionsContract, truncated: rows.length > 200, permissions: rows.slice(0, 200).map(row => ({ applicationId: row.application_id, app: row.app, company: row.company,
        purposeCode: row.purpose_code, purpose: row.purpose, name: row.share_name, email: row.share_email, organization: row.organization, state: row.state,
        decidedAt: row.decided_at.toISOString(), askAgainAt: row.ask_again_at?.toISOString() ?? null,
        privacyContact: row.privacy_contact, deleteBy: row.delete_by?.toISOString() ?? null, deletedAt: row.confirmed_at?.toISOString() ?? null })) };
    }, actor.expiresAt);
  }

  /**
   * What may leave AccessLobby for this person, app and purpose right now. Only
   * for a sign-in service that has already proved who both are; it is not a
   * route. Anything but `allowed` means: release nothing. An allowed answer
   * counts as use. The private ID comes from its own store, never from here.
   */
  async release(personId: string, applicationId: string, code: string): Promise<{ state: SharingState; name: boolean; email: boolean; work: WorkDetails | null }> {
    if (!validId(personId) || !validId(applicationId) || !purposeCode(code)) return fail(404, 'sharing_permission_not_found');
    return this.transaction(async db => {
      await db.query('SELECT 1 FROM applications WHERE id=$1 FOR SHARE', [applicationId]);
      const person = (await db.query<{ status: string }>('SELECT status FROM persons WHERE id=$1 FOR UPDATE', [personId])).rows[0];
      if (person?.status !== 'active') return fail(403, 'identity_suspended');
      const last = await this.last(db, personId, applicationId, code);
      if (last?.state !== 'allowed') return { state: last?.state ?? 'not_asked', name: false, email: false, work: null };
      await db.query(`INSERT INTO sharing_uses(person_id,application_id,purpose_code) VALUES($1,$2,$3)
        ON CONFLICT (person_id,application_id,purpose_code) DO UPDATE SET last_used_at=clock_timestamp()`, [personId, applicationId, code]);
      // Work details are read live: leaving the organization, or its withdrawal, ends them at once.
      const work = last.share_organization_id === null ? null : (await db.query<WorkDetails>(`SELECT o.name AS organization,m.role,i.workspace_binding_ref AS workspace
        FROM organizations o JOIN organization_memberships m ON m.organization_id=o.id AND m.person_id=$1 JOIN organization_installations i ON i.organization_id=o.id AND i.application_id=$2 AND i.state='confirmed'
        WHERE o.id=$3 AND ${workDetailsStand('o.id', '$1', '$4')}`, [personId, applicationId, last.share_organization_id, last.request_id])).rows[0] ?? null;
      return { state: 'allowed' as const, name: last.share_name, email: last.share_email, work };
    });
  }
}
