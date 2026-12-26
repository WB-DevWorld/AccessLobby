import { randomBytes, randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { lockApplicationManager, managedApplicationPredicate } from './application-managers.js';
import { authenticateApplicationOwnerRead, lockApplicationOwnerReadClient } from './application-owner-read.js';
import { applicationLaunchUrl } from './application-launch.js';
import { applicationConfigurationHash, lockCurrentReviewer, type ReviewApplicationRow } from './application-reviews.js';
import { applicationAddresses, ApplicationError, wellFormed } from './applications.js';
import type { AuthenticatedSubject } from './auth.js';
import { currentOperatorAuthentication, lockOperatorClientAuthentication } from './operator-authentication.js';
import { currentOperatorRole } from './operator-role-status.js';
import { OperatorError, validOperatorReference, type OperatorStore } from './operators.js';
import { validId } from './organizations.js';
import { originProofPresent, proofHost, proofValue, verifiableOrigin } from './origin-proof.js';
import { protectedSuspensionClients } from './suspend-app.js';

/**
 * CHG-001. The owner of an active app asks for a new address or entry rule; the
 * app keeps its present settings until a reviewed change is put in place.
 *  - A new address is proved by DNS before anyone can approve it.
 *  - An operator who neither asked nor manages the app reviews it.
 *  - A new entry rule alone starts at the approval. A new address starts when
 *    the owner says so, because their app must move at the same moment.
 */
export const applicationChangeContract = 'accesslobby.application-change.v0.1' as const;
export const adminApplicationChangesContract = 'accesslobby.admin-application-changes.v0.1' as const;
const fail = (status: number, code: string): never => { throw new ApplicationError(status, code); };
const refuse = (status: number, code: string): never => { throw new OperatorError(status, code); };

export type ChangeProblem = 'sign_in_service_unavailable' | 'sign_in_settings_differ' | 'address_proof_missing' |
  'address_proof_unavailable' | 'application_changed' | 'review_not_current';
export type Admission = 'authenticated_open' | 'grant_required';
export interface ApplicationChangeRow {
  id: string; application_id: string; requested_by: string; requested_at: Date; note: string; base_configuration_hash: string;
  from_redirect_uri: string; from_logout_uri: string; from_backchannel_logout_uri: string | null; from_admission: Admission;
  redirect_uri: string; logout_uri: string; backchannel_logout_uri: string | null; admission: Admission;
  origin_challenge: string; origin_verified_at: Date | null; origin_verified_host: string | null;
  status: 'requested' | 'approved' | 'switching' | 'done' | 'declined' | 'withdrawn'; revision: number;
  reviewed_by: string | null; reviewed_at: Date | null; review_reference: string | null; review_note: string | null;
  reviewer_grant_version: string | null; reviewer_person_version: string | null;
  attempts: number; problem: ChangeProblem | null; closed_at: Date | null;
}

/** SQL: the request keeps all three addresses. */
export const sameAddress = `(redirect_uri,logout_uri,backchannel_logout_uri) IS NOT DISTINCT FROM (from_redirect_uri,from_logout_uri,from_backchannel_logout_uri)`;
export const movesAddress = (change: ApplicationChangeRow) => change.redirect_uri !== change.from_redirect_uri ||
  change.logout_uri !== change.from_logout_uri || change.backchannel_logout_uri !== change.from_backchannel_logout_uri;
const movesSite = (change: ApplicationChangeRow) => new URL(change.redirect_uri).origin !== new URL(change.from_redirect_uri).origin;
/** A test app stays on its maker's own computer (TST-001), so it has no address to move. */
const canChange = (app: ReviewApplicationRow) => !app.test_only && app.status === 'active' && app.trust_class === 'first_party' && !protectedSuspensionClients.has(app.client_id);

function note(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 2000) return null;
  const text = value.normalize('NFC').replace(/\s+/g, ' ').trim(), length = [...text].length;
  return length < 10 || length > 500 || !wellFormed(text) || /[\x00-\x1f\x7f-\x9f\u200e\u200f\u202a-\u202e\u2066-\u2069]/.test(text) ? null : text;
}
function exactBody(input: unknown, fields: string[]): Record<string, unknown> | null {
  return input && typeof input === 'object' && !Array.isArray(input) && Object.keys(input).sort().join() === [...fields].sort().join()
    ? input as Record<string, unknown> : null;
}

/** Whether the app and the approval still are what they were. DNS is asked for separately, without any lock. */
export async function changeStillStands(db: PoolClient, app: ReviewApplicationRow | undefined, change: ApplicationChangeRow): Promise<ChangeProblem | null> {
  if (!app || !canChange(app) || applicationConfigurationHash(app) !== change.base_configuration_hash) return 'application_changed';
  const current = await db.query(`SELECT 1 FROM persons p JOIN platform_operator_roles r ON r.person_id=p.id
    WHERE p.id=$1 AND p.status='active' AND p.status_version=$2 AND r.role='application_reviewer' AND r.grant_version=$3 AND ${currentOperatorRole('r')}`,
  [change.reviewed_by, change.reviewer_person_version, change.reviewer_grant_version]);
  return current.rowCount ? null : 'review_not_current';
}

/** Puts an approved change in the register. The caller holds the app and the request, and has moved the sign-in service first if the address changes. */
export async function putChangeInPlace(db: PoolClient, app: ReviewApplicationRow, change: ApplicationChangeRow) {
  const moved = movesAddress(change);
  const updated = (await db.query<ReviewApplicationRow>(`UPDATE applications SET redirect_uri=$2,logout_uri=$3,backchannel_logout_uri=$4,admission=$5,
    origin_challenge=$6,origin_verified_at=$7,origin_verified_host=$8 WHERE id=$1 RETURNING *`, [app.id, change.redirect_uri, change.logout_uri,
    change.backchannel_logout_uri, change.admission, moved ? change.origin_challenge : app.origin_challenge,
    moved ? change.origin_verified_at : app.origin_verified_at, moved ? change.origin_verified_host : app.origin_verified_host])).rows[0]!;
  // The same independent review now stands for the app's new settings.
  await db.query(`INSERT INTO application_reviews(application_id,reviewer_person_id,decision,reference,configuration_hash,reviewer_grant_version,reviewer_person_version)
    VALUES($1,$2,'approved',$3,$4,$5,$6)`, [app.id, change.reviewed_by, change.review_reference, applicationConfigurationHash(updated),
    change.reviewer_grant_version, change.reviewer_person_version]);
  if (moved && movesSite(change)) {
    // The Open button must stay on the app's own site. Keep its page and move it to the new site.
    const launch = (await db.query<{ launch_url: string | null }>('SELECT launch_url FROM application_launches WHERE application_id=$1 FOR UPDATE', [app.id])).rows[0];
    let link: string | null = null;
    try { if (launch?.launch_url) link = applicationLaunchUrl(new URL(new URL(launch.launch_url).pathname, change.redirect_uri).href, change.redirect_uri); } catch { /* An operator sets a new one. */ }
    if (link) await db.query(`UPDATE application_launches SET launch_url=$2,revision=revision+1,updated_by=$3,updated_at=clock_timestamp(),reference=$4 WHERE application_id=$1`,
      [app.id, link, change.requested_by, change.review_reference]);
  }
  await db.query(`UPDATE application_change_requests SET status='done',problem=NULL,closed_at=clock_timestamp(),revision=revision+1 WHERE id=$1`, [change.id]);
  await db.query('INSERT INTO application_events(application_id,actor_person_id,action) VALUES($1,$2,$3)', [app.id, change.requested_by, 'application.change_in_place']);
}

export class ApplicationChangeStore {
  constructor(private readonly pool: Pool, private readonly operators: OperatorStore,
    private readonly lookupTxt?: (host: string) => Promise<string[][]>) {}

  private async transaction<T>(manager: string, appId: string, actor: AuthenticatedSubject, write: boolean,
    work: (db: PoolClient, app: ReviewApplicationRow) => Promise<T>): Promise<T> {
    if (!validId(manager) || !validId(appId)) return fail(404, 'application_not_found');
    const db = await this.pool.connect();
    try {
      await db.query('BEGIN');
      await db.query("SET LOCAL statement_timeout='5000ms'");
      await lockApplicationOwnerReadClient(db, actor);
      const app = (await db.query<ReviewApplicationRow>(`SELECT * FROM applications
        WHERE id=$1 AND ${managedApplicationPredicate('applications', '$2')} FOR ${write ? 'UPDATE' : 'SHARE'}`, [appId, manager])).rows[0];
      if (!app || !await lockApplicationManager(db, app, manager)) return fail(404, 'application_not_found');
      await authenticateApplicationOwnerRead(db, manager, actor);
      const result = await work(db, app);
      await authenticateApplicationOwnerRead(db, manager, actor);
      await db.query('COMMIT');
      return result;
    } catch (error) { await db.query('ROLLBACK').catch(() => {}); throw error; }
    finally { db.release(); }
  }

  private async view(db: PoolClient, app: ReviewApplicationRow) {
    // The open request, or else the last one that ended.
    const change = (await db.query<ApplicationChangeRow>(`SELECT * FROM application_change_requests WHERE application_id=$1
      ORDER BY (closed_at IS NULL) DESC,requested_at DESC,id LIMIT 1`, [app.id])).rows[0];
    // Who would be kept out if the app began to need a grant: people who entered and hold no current one.
    const withoutGrant = app.admission === 'grant_required' ? 0 : (await db.query<{ count: number }>(`SELECT count(*)::int AS count
      FROM application_members m JOIN persons p ON p.id=m.person_id AND p.status='active'
      WHERE m.application_id=$1 AND NOT EXISTS(SELECT 1 FROM application_grants g WHERE g.application_id=m.application_id AND g.person_id=m.person_id
        AND g.status='active' AND (g.expires_at IS NULL OR g.expires_at>clock_timestamp()))`, [app.id])).rows[0]!.count;
    return { contract: applicationChangeContract,
      application: { id: app.id, clientId: app.client_id, name: app.name, platform: app.platform, configurationHash: applicationConfigurationHash(app) },
      current: { redirectUri: app.redirect_uri, logoutUri: app.logout_uri, backchannelLogoutUri: app.backchannel_logout_uri, admission: app.admission },
      canChange: canChange(app), peopleWithoutGrant: withoutGrant, change: change ? this.present(change) : null };
  }

  private present(change: ApplicationChangeRow) {
    const moves = movesAddress(change);
    return { id: change.id, status: change.status, revision: change.revision, requestedAt: change.requested_at.toISOString(), note: change.note,
      from: { redirectUri: change.from_redirect_uri, logoutUri: change.from_logout_uri, backchannelLogoutUri: change.from_backchannel_logout_uri, admission: change.from_admission },
      to: { redirectUri: change.redirect_uri, logoutUri: change.logout_uri, backchannelLogoutUri: change.backchannel_logout_uri, admission: change.admission },
      proof: moves ? { host: proofHost(change.redirect_uri), value: proofValue(change.origin_challenge), checkedAt: change.origin_verified_at?.toISOString() ?? null } : null,
      reviewedAt: change.reviewed_at?.toISOString() ?? null, reviewNote: change.review_note, problem: change.problem,
      closedAt: change.closed_at?.toISOString() ?? null };
  }

  detail(manager: string, appId: string, actor: AuthenticatedSubject) {
    return this.transaction(manager, appId, actor, false, (db, app) => this.view(db, app));
  }

  async request(manager: string, appId: string, actor: AuthenticatedSubject, input: unknown) {
    const body = exactBody(input, ['redirectUri', 'logoutUri', 'backchannelLogoutUri', 'admission', 'note', 'expectedConfigurationHash']);
    if (!body || typeof body.expectedConfigurationHash !== 'string') return fail(400, 'invalid_application_change');
    const reason = note(body.note);
    if (reason === null) return fail(400, 'invalid_application_change_note');
    if (body.admission !== 'authenticated_open' && body.admission !== 'grant_required') return fail(400, 'invalid_admission');
    const admission = body.admission;
    return this.transaction(manager, appId, actor, true, async (db, app) => {
      if (!canChange(app)) return fail(409, 'application_change_unavailable');
      if (applicationConfigurationHash(app) !== body.expectedConfigurationHash) return fail(409, 'application_changed');
      if ((await db.query('SELECT 1 FROM application_change_requests WHERE application_id=$1 AND closed_at IS NULL', [app.id])).rowCount) return fail(409, 'application_change_open');
      const next = applicationAddresses(body, app.platform);
      const moves = next.redirectUri !== app.redirect_uri || next.logoutUri !== app.logout_uri || next.backchannelLogoutUri !== app.backchannel_logout_uri;
      if (!moves && admission === app.admission) return fail(400, 'application_change_empty');
      if (moves && !verifiableOrigin(next.redirectUri)) return fail(409, 'public_domain_required');
      // The same host keeps its record. A new host needs a new value.
      const challenge = new URL(next.redirectUri).hostname === new URL(app.redirect_uri).hostname ? app.origin_challenge : randomBytes(32).toString('base64url');
      await db.query(`INSERT INTO application_change_requests(id,application_id,requested_by,note,base_configuration_hash,from_redirect_uri,from_logout_uri,
        from_backchannel_logout_uri,from_admission,redirect_uri,logout_uri,backchannel_logout_uri,admission,origin_challenge)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`, [randomUUID(), app.id, manager, reason, body.expectedConfigurationHash, app.redirect_uri,
        app.logout_uri, app.backchannel_logout_uri, app.admission, next.redirectUri, next.logoutUri, next.backchannelLogoutUri, admission, challenge]);
      await this.event(db, app.id, manager, 'change_requested');
      return this.view(db, app);
    });
  }

  private event(db: PoolClient, appId: string, person: string, action: string) {
    return db.query('INSERT INTO application_events(application_id,actor_person_id,action) VALUES($1,$2,$3)', [appId, person, `application.${action}`]);
  }

  private async open(db: PoolClient, app: ReviewApplicationRow, changeId: unknown, input: unknown): Promise<ApplicationChangeRow> {
    const body = exactBody(input, ['expectedRevision']);
    if (!body || !Number.isSafeInteger(body.expectedRevision)) return fail(400, 'invalid_application_change');
    if (!validId(changeId)) return fail(404, 'application_change_not_found');
    const change = (await db.query<ApplicationChangeRow>('SELECT * FROM application_change_requests WHERE id=$1 AND application_id=$2 FOR UPDATE', [changeId, app.id])).rows[0];
    if (!change) return fail(404, 'application_change_not_found');
    return change.revision === body.expectedRevision && !change.closed_at ? change : fail(409, 'application_change_moved_on');
  }

  /** As for a new app: no database connection is held while the app's own domain answers. */
  async prove(manager: string, appId: string, actor: AuthenticatedSubject, changeId: unknown, input: unknown) {
    const provable = async (db: PoolClient, app: ReviewApplicationRow) => {
      const change = await this.open(db, app, changeId, input);
      return change.status === 'requested' && movesAddress(change) ? change : fail(409, 'application_change_moved_on');
    };
    const { redirect_uri, origin_challenge } = await this.transaction(manager, appId, actor, true, provable);
    const host = proofHost(redirect_uri);
    let found: boolean;
    try { found = await originProofPresent(host, origin_challenge, this.lookupTxt); }
    catch { return fail(503, 'origin_verification_unavailable'); }
    if (!found) return fail(409, 'origin_proof_missing');
    return this.transaction(manager, appId, actor, true, async (db, app) => {
      const change = await provable(db, app);
      await db.query(`UPDATE application_change_requests SET origin_verified_at=clock_timestamp(),origin_verified_host=$2,problem=NULL,revision=revision+1 WHERE id=$1`, [change.id, host]);
      await this.event(db, app.id, manager, 'change_address_proved');
      return this.view(db, app);
    });
  }

  withdraw(manager: string, appId: string, actor: AuthenticatedSubject, changeId: unknown, input: unknown) {
    return this.transaction(manager, appId, actor, true, async (db, app) => {
      const change = await this.open(db, app, changeId, input);
      // While it switches, the sign-in service may already have the new address.
      if (change.status === 'switching') return fail(409, 'application_change_switching');
      await db.query(`UPDATE application_change_requests SET status='withdrawn',closed_at=clock_timestamp(),revision=revision+1 WHERE id=$1`, [change.id]);
      await this.event(db, app.id, manager, 'change_withdrawn');
      return this.view(db, app);
    });
  }

  /** The owner chooses the moment. The private worker checks everything again and moves the sign-in service. */
  switch(manager: string, appId: string, actor: AuthenticatedSubject, changeId: unknown, input: unknown) {
    return this.transaction(manager, appId, actor, true, async (db, app) => {
      const change = await this.open(db, app, changeId, input);
      if (change.status !== 'approved') return fail(409, 'application_change_moved_on');
      const problem = await changeStillStands(db, app, change);
      if (problem === 'review_not_current') await reopenForReview(db, change.id);
      else if (problem) return fail(409, problem);
      else {
        await db.query(`UPDATE application_change_requests SET status='switching',attempts=0,next_attempt_at=clock_timestamp(),problem=NULL,revision=revision+1 WHERE id=$1`, [change.id]);
        await this.event(db, app.id, manager, 'change_started');
      }
      return this.view(db, app);
    });
  }

  /** Everything an operator can still act on or is waiting for, the oldest first. */
  async list(actor: string, auth: AuthenticatedSubject) {
    await this.operators.require(actor, 'read');
    return this.operators.read(actor, async db => {
      const rows = (await db.query<ApplicationChangeRow & { client_id: string; name: string; organization: string | null; people: number; yours: boolean; reviewer: boolean; stale: boolean; app: ReviewApplicationRow }>(
        `SELECT c.*,a.client_id,a.name,o.name AS organization,(SELECT count(*)::int FROM application_members m WHERE m.application_id=a.id) AS people,
          (c.requested_by=$1 OR a.owner_person_id=$1 OR ${managedApplicationPredicate('a', '$1')}) AS yours,
          EXISTS(SELECT 1 FROM platform_operator_roles r WHERE r.person_id=$1 AND r.role='application_reviewer' AND ${currentOperatorRole('r')}) AS reviewer
        FROM application_change_requests c JOIN applications a ON a.id=c.application_id LEFT JOIN organizations o ON o.id=a.owner_organization_id
        WHERE c.closed_at IS NULL ORDER BY (c.status='requested') DESC,c.requested_at,c.id LIMIT 101`, [actor])).rows;
      return { contract: adminApplicationChangesContract, truncated: rows.length > 100, changes: rows.slice(0, 100).map(row => ({ ...this.present(row),
        application: { id: row.application_id, clientId: row.client_id, name: row.name, organization: row.organization, people: row.people },
        requestedBy: row.requested_by, yours: row.yours, canDecide: row.reviewer && !row.yours && row.status === 'requested' })) };
    }, auth);
  }

  async decide(actor: string, changeId: string, input: unknown, auth: AuthenticatedSubject) {
    await this.operators.require(actor, 'review');
    if (!validId(changeId)) return refuse(404, 'application_change_not_found');
    const body = exactBody(input, ['decision', 'reference', 'note', 'expectedRevision']), decision = body?.decision;
    if (!body || (decision !== 'approve' && decision !== 'decline') || !validOperatorReference(body.reference) || !Number.isSafeInteger(body.expectedRevision)) return refuse(400, 'invalid_application_change_decision');
    // The owner is told why, so that they can ask again.
    const words = body.note === null ? null : note(body.note);
    if (words === null && (decision === 'decline' || body.note !== null)) return refuse(400, 'invalid_application_change_note');
    const db = await this.pool.connect();
    try {
      await db.query('BEGIN');
      await db.query("SET LOCAL statement_timeout='5000ms'");
      await lockOperatorClientAuthentication(db, auth);
      // The app before the request, as the owner and the worker lock them.
      const app = (await db.query<ReviewApplicationRow>(`SELECT * FROM applications WHERE id=(SELECT application_id FROM application_change_requests WHERE id=$1) FOR UPDATE`, [changeId])).rows[0];
      if (!app) return refuse(404, 'application_change_not_found');
      const manages = await lockApplicationManager(db, app, actor);
      const authority = await lockCurrentReviewer(db, actor, [app.owner_person_id]);
      await currentOperatorAuthentication(db, actor, auth);
      const change = (await db.query<ApplicationChangeRow>('SELECT * FROM application_change_requests WHERE id=$1 FOR UPDATE', [changeId])).rows[0]!;
      if (manages || app.owner_person_id === actor || change.requested_by === actor) return refuse(403, 'independent_reviewer_required');
      if (change.status !== 'requested' || change.revision !== body.expectedRevision) return refuse(409, 'application_change_moved_on');
      if (decision === 'approve') {
        if (!canChange(app) || applicationConfigurationHash(app) !== change.base_configuration_hash) return refuse(409, 'application_changed');
        if (movesAddress(change) && !change.origin_verified_at) return refuse(409, 'origin_proof_required');
      }
      const decided = (await db.query<ApplicationChangeRow>(`UPDATE application_change_requests SET status=$2,reviewed_by=$3,reviewed_at=clock_timestamp(),review_reference=$4,review_note=$5,
        reviewer_grant_version=$6,reviewer_person_version=$7,problem=NULL,closed_at=CASE WHEN $2='declined' THEN clock_timestamp() END,revision=revision+1 WHERE id=$1 RETURNING *`,
      [change.id, decision === 'approve' ? 'approved' : 'declined', actor, body.reference, words, authority.grantVersion, authority.personVersion])).rows[0]!;
      await this.event(db, app.id, actor, decision === 'approve' ? 'change_approved' : 'change_declined');
      await db.query(`INSERT INTO operator_audit_events(actor_person_id,action,target_type,target_id,reference) VALUES($1,$2,'application',$3,$4)`,
        [actor, `application.change_${decision === 'approve' ? 'approved' : 'declined'}`, app.id, body.reference]);
      const done = decision === 'approve' && !movesAddress(change);
      if (done) await putChangeInPlace(db, app, decided);
      await currentOperatorAuthentication(db, actor, auth);
      await db.query('COMMIT');
      return { contract: adminApplicationChangesContract, id: change.id, status: done ? 'done' as const : decided.status };
    } catch (error) { await db.query('ROLLBACK').catch(() => {}); throw error; }
    finally { db.release(); }
  }
}

/** The person who approved it no longer may. The proof stays; someone else reviews it. */
export function reopenForReview(db: PoolClient, id: string) {
  return db.query(`UPDATE application_change_requests SET status='requested',reviewed_by=NULL,reviewed_at=NULL,review_reference=NULL,review_note=NULL,
    reviewer_grant_version=NULL,reviewer_person_version=NULL,problem='review_not_current',revision=revision+1 WHERE id=$1`, [id]);
}
