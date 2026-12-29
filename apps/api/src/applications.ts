import { randomBytes, randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { validId } from './organizations.js';
import { originProofPresent, proofHost, proofValue, verifiableOrigin } from './origin-proof.js';
import type { AuthenticatedSubject } from './auth.js';
import { isCurrentPersonAuthentication } from './identity.js';
import { lockRequestAuthentication, lockRequestClientAuthentication, RequestAuthenticationError } from './request-authentication.js';
import { applicationEntryUrl } from './application-launch.js';
import { lockApplicationManager, managedApplicationPredicate } from './application-managers.js';
import { managersInTime } from './organization-managers.js';

export class ApplicationError extends Error {
  constructor(public readonly status: number, public readonly code: string) { super(code); }
}
export class ClientRegistryUnavailable extends Error {}
const fail = (status: number, code: string): never => { throw new ApplicationError(status, code); };

export type ApplicationPlatform = 'web' | 'wordpress';
export type ApplicationUrlPurpose = 'callback' | 'logout' | 'backchannel';

export function exactApplicationUrl(value: unknown, platform: ApplicationPlatform = 'web', purpose?: ApplicationUrlPurpose): string {
  if (typeof value !== 'string' || value.length > 2048 || /[\x00-\x20\x7f*]/.test(value)) return fail(400, 'invalid_application_url');
  let url: URL;
  try { url = new URL(value); } catch { return fail(400, 'invalid_application_url'); }
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname))) ||
      !url.hostname || url.username || url.password || value.includes('#') || url.href !== value) {
    return fail(400, 'invalid_application_url');
  }
  // WordPress core dispatches these actions on wp-login.php. Permit only this
  // registered static query profile, never caller-supplied return URLs/tokens.
  if (platform === 'wordpress') {
    if (purpose === 'callback' || purpose === 'logout') {
      const action = purpose === 'callback' ? 'al_callback' : 'al_signed_out';
      if (!url.pathname.endsWith('/wp-login.php') || /%2f|%5c/i.test(url.pathname) || url.search !== `?action=${action}`) {
        return fail(400, 'invalid_application_url');
      }
    } else if (purpose !== 'backchannel' || (value.includes('?') &&
        !/^\?rest_route=(?:\/accesslobby\/v1\/backchannel-logout|%2faccesslobby%2fv1%2fbackchannel-logout)$/i.test(url.search))) {
      return fail(400, 'invalid_application_url');
    }
  } else if (platform !== 'web' || value.includes('?')) return fail(400, 'invalid_application_url');
  return value;
}

/** The three addresses of one app: exact, on one site, and one wp-login.php path for WordPress. */
export function applicationAddresses(input: { redirectUri?: unknown; logoutUri?: unknown; backchannelLogoutUri?: unknown }, platform: ApplicationPlatform) {
  const redirectUri = exactApplicationUrl(input.redirectUri, platform, 'callback');
  const logoutUri = exactApplicationUrl(input.logoutUri, platform, 'logout');
  if (new URL(redirectUri).origin !== new URL(logoutUri).origin) return fail(400, 'application_origin_mismatch');
  if (platform === 'wordpress' && new URL(redirectUri).pathname !== new URL(logoutUri).pathname) return fail(400, 'application_path_mismatch');
  const backchannelLogoutUri = input.backchannelLogoutUri === undefined || input.backchannelLogoutUri === null || input.backchannelLogoutUri === ''
    ? null : exactApplicationUrl(input.backchannelLogoutUri, platform, 'backchannel');
  if (backchannelLogoutUri && new URL(redirectUri).origin !== new URL(backchannelLogoutUri).origin) return fail(400, 'application_origin_mismatch');
  return { redirectUri, logoutUri, backchannelLogoutUri };
}

/** Half of a surrogate pair is not text PostgreSQL can store. */
export const wellFormed = (value: string) => !/\p{Surrogate}/u.test(value);

/** Plain text on one line. Control and direction-changing characters are
 * refused, so a description cannot disguise the text around it. */
export function applicationDescription(value: unknown): string | null {
  if (value === null || value === '') return null;
  if (typeof value !== 'string' || value.length > 1000) return fail(400, 'invalid_application_description');
  const text = value.normalize('NFC').replace(/\s+/g, ' ').trim();
  if (text === '') return null;
  const length = [...text].length;
  if (length < 10 || length > 280 || !wellFormed(text) ||
      /[\x00-\x1f\x7f-\x9f\u200e\u200f\u202a-\u202e\u2066-\u2069]/.test(text)) return fail(400, 'invalid_application_description');
  return text;
}

interface OriginBinding { redirect_uri: string; origin_challenge: string; lifecycle_revision: string }

interface RequestInput { clientId?: unknown; name?: unknown; redirectUri?: unknown; logoutUri?: unknown; backchannelLogoutUri?: unknown;
  visibility?: unknown; admission?: unknown; platform?: unknown; organizationId?: unknown; description?: unknown }

/** UTC calendar round-trip prevents Date.parse from normalizing impossible dates. */
export function applicationGrantExpiry(value: unknown, now = Date.now()): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value)) return fail(400, 'invalid_expiry');
  const instant = Date.parse(value), canonical = value.length === 20 ? value.replace(/Z$/, '.000Z') : value;
  if (!Number.isFinite(instant) || instant <= now || new Date(instant).toISOString() !== canonical) return fail(400, 'invalid_expiry');
  return canonical;
}

/** Auth is supplied only by the verified HTTP boundary, never by a request body. */
export async function lockApplicationOwnerClientAuthentication(db: PoolClient, auth?: AuthenticatedSubject) {
  if (auth === undefined) return;
  if (!auth || auth.client !== 'accesslobby-web' || !auth.sid) return fail(401, 'session_ended');
  try { await lockRequestClientAuthentication(db, auth); }
  catch (error) {
    if (error instanceof RequestAuthenticationError) return fail(error.status, error.code);
    throw error;
  }
}

export async function currentGrantOwnerAuthentication(db: PoolClient, owner: string,
  person: { status: string; session_not_before: string }, auth?: AuthenticatedSubject) {
  if (person.status !== 'active') return fail(403, 'application_owner_unavailable');
  if (auth === undefined) return; // Existing trusted internal callers have no browser authentication context.
  await lockApplicationOwnerClientAuthentication(db, auth);
  if (!auth || auth.client !== 'accesslobby-web' || !auth.sid || !Number.isSafeInteger(auth.expiresAt) ||
      auth.expiresAt! <= Math.floor(Date.now() / 1000) ||
      !isCurrentPersonAuthentication({ sessionNotBefore: Number(person.session_not_before) }, auth)) return fail(401, 'session_ended');
  const link = await db.query('SELECT 1 FROM iam_subject_links WHERE person_id=$1 AND issuer=$2 AND subject=$3', [owner, auth.issuer, auth.subject]);
  if (!link.rowCount) return fail(401, 'session_ended');
  const revoked = await db.query('SELECT 1 FROM revoked_oidc_sessions WHERE issuer=$1 AND sid=$2 AND expires_at>clock_timestamp() AND ($3::bigint IS NULL OR ended_at>=to_timestamp($3))', [auth.issuer, auth.sid, auth.authTime ?? null]);
  if (revoked.rowCount || auth.expiresAt! <= Math.floor(Date.now() / 1000)) return fail(401, 'session_ended');
}

/** SQL for "this person may see this app", for applications a joined with their
 * application_grants row g. The app list and favourites use the same rule. */
const visibleToPerson = `a.status='active' AND a.trust_class='first_party'
          AND (a.visibility='discoverable' OR (g.status='active' AND (g.expires_at IS NULL OR g.expires_at>clock_timestamp())))`;

export const applicationFavouriteContract = 'accesslobby.application-favourite.v0.1' as const;

export class ApplicationStore {
  constructor(private readonly pool: Pool, private readonly legacyClients: string[],
    private readonly lookupTxt?: (host: string) => Promise<string[][]>) {}

  private async transaction<T>(auth: AuthenticatedSubject | undefined, work: (db: PoolClient) => Promise<T>): Promise<T> {
    const db = await this.pool.connect();
    try {
      await db.query('BEGIN'); await db.query("SET LOCAL statement_timeout='5000ms'");
      // Calling-client first keeps later target-app/person locks in one order.
      // Entry is also used by peer clients, so retain its verified client here.
      if (auth !== undefined) {
        try { await lockRequestClientAuthentication(db, auth); }
        catch (error) {
          if (error instanceof RequestAuthenticationError) return fail(error.status, error.code);
          throw error;
        }
      }
      const result = await work(db); await db.query('COMMIT'); return result;
    }
    catch (error) { await db.query('ROLLBACK'); throw error; }
    finally { db.release(); }
  }

  private async ownerAuthentication(db: PoolClient, owner: string, auth?: AuthenticatedSubject) {
    // Historical protected upgrade fixtures use this trusted internal entry
    // before migration011. HTTP always supplies auth and requires the real cutoff.
    const columns = auth === undefined ? 'status,0::bigint AS session_not_before' : 'status,session_not_before';
    const person = (await db.query<{ status: string; session_not_before: string }>(
      `SELECT ${columns} FROM persons WHERE id=$1 FOR SHARE`, [owner])).rows[0];
    if (!person) return fail(403, 'application_owner_unavailable');
    await currentGrantOwnerAuthentication(db, owner, person, auth);
  }

  async allowedClient(clientId: string): Promise<boolean> {
    try {
      const result = await this.pool.query<{ status: string; trust_class: string }>(
        'SELECT status, trust_class FROM applications WHERE client_id = $1', [clientId]);
      const app = result.rows[0];
      return app ? app.status === 'active' && app.trust_class === 'first_party' : this.legacyClients.includes(clientId);
    } catch { throw new ClientRegistryUnavailable('Client registry unavailable'); }
  }

  /** `service` is set when a platform's own service files the request (PLT-001). It then keeps its own limit instead of the person's. */
  async request(personId: string, input: RequestInput, auth?: AuthenticatedSubject,
    service?: { before: (db: PoolClient) => Promise<void>; after: (db: PoolClient, id: string) => Promise<void> }) {
    const clientId = input?.clientId;
    const name = typeof input?.name === 'string' ? input.name.trim() : '';
    if (typeof clientId !== 'string' || clientId.length > 80 || !/^[a-z0-9_-]+$/.test(clientId) ||
        ['accesslobby-web', 'accesslobby-api'].includes(clientId) || this.legacyClients.includes(clientId)) return fail(400, 'invalid_client_id');
    if (name.length < 2 || name.length > 120 || /[\x00-\x1f\x7f]/.test(name)) return fail(400, 'invalid_application_name');
    const platform = input.platform ?? 'web';
    if (platform !== 'web' && platform !== 'wordpress') return fail(400, 'invalid_application_platform');
    const { redirectUri, logoutUri, backchannelLogoutUri } = applicationAddresses(input, platform);
    if (input.visibility !== 'discoverable' && input.visibility !== 'hidden') return fail(400, 'invalid_visibility');
    if (input.admission !== 'authenticated_open' && input.admission !== 'grant_required') return fail(400, 'invalid_admission');
    // OWN-001: absent or null registers a personal app, as before.
    const organizationId = input.organizationId === undefined || input.organizationId === null ? null : input.organizationId;
    if (organizationId !== null && !validId(organizationId)) return fail(400, 'invalid_organization');
    // DIR-001: AccessLobby's own form always sends one. Older callers may leave it out.
    const description = input.description === undefined ? null : applicationDescription(input.description);
    if (input.description !== undefined && description === null) return fail(400, 'invalid_application_description');
    return this.transaction(auth, async db => {
      // Existing client IDs stay reserved through cancellation. Refuse known
      // duplicates before the person lock, avoiding an app/person lock cycle
      // with lifecycle mutations. The unique constraint still guards new races.
      const taken = await db.query('SELECT id FROM applications WHERE client_id=$1', [clientId]);
      if (taken.rowCount) return fail(409, 'client_id_taken');
      await service?.before(db);
      // Serialize a person's requests and bound pending review work.
      await db.query('SELECT id FROM persons WHERE id = $1 FOR UPDATE', [personId]);
      await this.ownerAuthentication(db, personId, auth);
      // Only an organization's current owners and administrators register an app for it.
      if (organizationId !== null && !await lockApplicationManager(db,
        { owner_person_id: personId, owner_organization_id: (organizationId as string).toLowerCase() }, personId)) {
        return fail(403, 'organization_permission_denied');
      }
      if (organizationId !== null && !await managersInTime(db, organizationId as string)) return fail(409, 'managers_required');
      const pending = await db.query<{ count: string }>(
        "SELECT count(*) FROM applications WHERE owner_person_id = $1 AND status = 'requested'", [personId]);
      if (!service && Number(pending.rows[0]?.count ?? 0) >= 10) return fail(429, 'too_many_application_requests');
      const id = randomUUID();
      const challenge = randomBytes(32).toString('base64url');
      try {
        // Historical upgrade fixtures call this before migration 029, so a
        // personal app leaves the organization column to its default.
        const values = [id, clientId, name, personId, redirectUri, logoutUri, backchannelLogoutUri, input.visibility, input.admission, challenge, platform];
        await db.query(organizationId === null
          ? 'INSERT INTO applications (id, client_id, name, owner_person_id, redirect_uri, logout_uri, backchannel_logout_uri, visibility, admission, origin_challenge, platform) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)'
          : 'INSERT INTO applications (id, client_id, name, owner_person_id, redirect_uri, logout_uri, backchannel_logout_uri, visibility, admission, origin_challenge, platform, owner_organization_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)',
        organizationId === null ? values : [...values, (organizationId as string).toLowerCase()]);
      } catch (error) {
        if ((error as { code?: string }).code === '23505') return fail(409, 'client_id_taken');
        throw error;
      }
      // Describing an app never lists it publicly: that is a separate choice.
      if (description !== null) await db.query('INSERT INTO application_directory_entries(application_id,description,changed_by) VALUES($1,$2,$3)', [id, description, personId]);
      await this.event(db, id, personId, 'application.requested');
      await service?.after(db, id);
      await this.ownerAuthentication(db, personId, auth);
      return { id, clientId, name, platform, visibility: input.visibility, admission: input.admission, status: 'requested', backchannelLogoutUri,
        ...(description === null ? {} : { description }),
        organizationId: organizationId === null ? null : (organizationId as string).toLowerCase(),
        originVerificationHost: proofHost(redirectUri), originVerificationValue: proofValue(challenge) };
    });
  }

  async mine(personId: string, auth?: AuthenticatedSubject) {
    return this.transaction(auth, async db => {
      await this.ownerAuthentication(db, personId, auth);
      const result = await db.query(
        `SELECT a.id, a.client_id AS "clientId", a.name, a.platform, a.visibility, a.admission, a.status, a.created_at AS "createdAt",
          a.redirect_uri AS "redirectUri", a.backchannel_logout_uri AS "backchannelLogoutUri",
          a.origin_challenge AS "originChallenge", a.origin_verified_at AS "originVerifiedAt",
          a.owner_organization_id AS "organizationId", o.name AS "organizationName"
          FROM applications a LEFT JOIN organizations o ON o.id = a.owner_organization_id
          WHERE ${managedApplicationPredicate('a', '$1')} ORDER BY a.created_at DESC, a.id`, [personId]);
      await this.ownerAuthentication(db, personId, auth);
      return result.rows.map(({ redirectUri, originChallenge, ...row }) => ({ ...row,
        originVerificationHost: proofHost(redirectUri), originVerificationValue: proofValue(originChallenge) }));
    });
  }

  private async verifiableApplication(db: PoolClient, actor: string, appId: string, lock: 'none' | 'update') {
    // Protected pre-012 upgrade fixtures still verify through this path, so read
    // the lifecycle revision without requiring that later column to exist.
    const result = await db.query<OriginBinding & { owner_person_id: string; owner_organization_id: string | null; status: string }>(
      `SELECT owner_person_id, to_jsonb(applications)->>'owner_organization_id' AS owner_organization_id, status, redirect_uri, origin_challenge,
          COALESCE(to_jsonb(applications)->>'lifecycle_revision', '') AS lifecycle_revision
        FROM applications WHERE id = $1${lock === 'update' ? ' FOR UPDATE' : ''}`, [appId]);
    const app = result.rows[0];
    if (!app || !await lockApplicationManager(db, app, actor)) return fail(404, 'application_not_found');
    if (app.status !== 'requested') return fail(409, 'application_verification_unavailable');
    return app;
  }

  /** The DNS answer is controlled by the application's domain and may take the
   * full lookup limit. Never hold a pooled connection, transaction or row lock
   * across it: read the binding, release, look up, then re-lock and require the
   * same owner, request state, route, challenge and lifecycle revision together
   * with current owner authentication before recording proof. */
  async verifyOrigin(actor: string, appId: string, auth?: AuthenticatedSubject) {
    if (!validId(appId)) return fail(400, 'invalid_id');
    const bound = await this.transaction(auth, async db => {
      const app = await this.verifiableApplication(db, actor, appId, 'none');
      await this.ownerAuthentication(db, actor, auth);
      if (!verifiableOrigin(app.redirect_uri)) return fail(409, 'public_domain_required');
      return { redirect_uri: app.redirect_uri, origin_challenge: app.origin_challenge, lifecycle_revision: app.lifecycle_revision };
    });
    const host = proofHost(bound.redirect_uri);
    let found: boolean;
    try { found = await originProofPresent(host, bound.origin_challenge, this.lookupTxt); }
    catch { return fail(503, 'origin_verification_unavailable'); }
    if (!found) return fail(409, 'origin_proof_missing');
    return this.transaction(auth, async db => {
      const app = await this.verifiableApplication(db, actor, appId, 'update');
      // An edit, cancellation/resubmission or challenge rotation during the
      // lookup makes the observed answer evidence for a different request.
      if (app.redirect_uri !== bound.redirect_uri || app.origin_challenge !== bound.origin_challenge ||
          app.lifecycle_revision !== bound.lifecycle_revision) return fail(409, 'application_verification_unavailable');
      await this.ownerAuthentication(db, actor, auth);
      await db.query('UPDATE applications SET origin_verified_at = now(), origin_verified_host = $2 WHERE id = $1', [appId, host]);
      await this.event(db, appId, actor, 'application.origin_verified');
      await this.ownerAuthentication(db, actor, auth);
      return { applicationId: appId, originVerified: true, originVerificationHost: host };
    });
  }

  async visible(personId: string, auth?: AuthenticatedSubject, includeLaunch = false) {
    if (auth && auth.client !== 'accesslobby-web') return fail(403, 'first_party_only');
    const present = await this.transaction(auth, async db => {
      type Row = { id: string; clientId: string; name: string; platform: ApplicationPlatform;
        visibility: 'discoverable' | 'hidden'; admission: 'authenticated_open' | 'grant_required';
        redirect_uri: string; grant_status: string | null; grant_expires_at: Date | null; signup_open: boolean; member: boolean; description: string | null;
        favourite: boolean; last_used_at: Date | null };
      const sql = `SELECT a.id, a.client_id AS "clientId", a.name, a.platform, a.visibility, a.admission,
          a.redirect_uri,g.status AS grant_status,g.expires_at AS grant_expires_at,a.signup_open,
          EXISTS (SELECT 1 FROM application_members m WHERE m.application_id=a.id AND m.person_id=$1) AS member,e.description,
          f.person_id IS NOT NULL AS favourite,c.last_signed_in_at AS last_used_at
        FROM applications a LEFT JOIN application_grants g ON g.application_id=a.id AND g.person_id=$1
          LEFT JOIN application_directory_entries e ON e.application_id=a.id
          -- DIR-003: this person's own favourites and last sign-in; a disconnected app is not recent.
          LEFT JOIN person_favourite_applications f ON f.application_id=a.id AND f.person_id=$1
          LEFT JOIN person_application_connections c ON c.client_id=a.client_id AND c.person_id=$1 AND c.disconnected_at IS NULL
        WHERE ${visibleToPerson}
          AND ($2::uuid[] IS NULL OR a.id=ANY($2::uuid[])) ORDER BY a.name,a.id`;
      // First lock candidate app rows, matching grant/suspension writers. Read
      // grants again at a fresh statement snapshot after those locks are held.
      const locked = await db.query<Row>(sql + ' FOR SHARE OF a', [personId, null]);
      if (auth !== undefined) await lockRequestAuthentication(db, personId, auth);
      else await this.ownerAuthentication(db, personId);
      const rows = (await db.query<Row>(sql, [personId, locked.rows.map(row => row.id)])).rows;
      const launches = includeLaunch && rows.length ? (await db.query<{ application_id: string; launch_url: string | null }>(
        'SELECT application_id,launch_url FROM application_launches WHERE application_id=ANY($1::uuid[]) FOR SHARE',
        [rows.map(row => row.id)])).rows : [];
      if (auth !== undefined) await lockRequestAuthentication(db, personId, auth);
      else await this.ownerAuthentication(db, personId);
      // Materialize after COMMIT with the final wall clock. An expiry during
      // metadata/authentication waits cannot retain hidden discovery or a link.
      return () => rows.flatMap(row => {
        const granted = row.grant_status === 'active' && (row.grant_expires_at === null || row.grant_expires_at.getTime() > Date.now());
        if (row.visibility === 'hidden' && !granted) return [];
        // ADR 033: a closed sign-up admits members and current grants only.
        const joinable = row.signup_open || row.member;
        const admitted = (row.admission === 'authenticated_open' && joinable) || granted;
        // Why this person can or cannot enter, for the app list only.
        const membersOnly = row.admission === 'authenticated_open' && !row.signup_open && row.member;
        const grantEnded = row.admission === 'grant_required' && !granted && row.grant_status !== null
          ? row.grant_status === 'active' ? 'expired' : 'revoked' : undefined;
        const stored = launches.find(link => link.application_id === row.id)?.launch_url;
        const launchUrl = admitted && !['accesslobby-web', 'accesslobby-api'].includes(row.clientId) ? applicationEntryUrl(stored, row.redirect_uri) : null;
        return [{ id: row.id, clientId: row.clientId, name: row.name, platform: row.platform,
          visibility: row.visibility, admission: row.admission, admitted, ...(row.description ? { description: row.description } : {}), ...(!joinable && !granted ? { signupClosed: true } : {}),
          ...(membersOnly ? { membersOnly } : {}), ...(grantEnded ? { grantEnded } : {}),
          ...(launchUrl ? { launchUrl } : {}), ...(row.favourite ? { favourite: true } : {}),
          ...(row.last_used_at ? { lastUsedAt: row.last_used_at.toISOString() } : {}) }];
      });
    });
    return present();
  }

  /** DIR-003. Adds or removes the person's own favourite. Repeating either is
   * harmless. An app they may not see answers as one that does not exist;
   * removing always works, because it says nothing about the app. */
  async favourite(personId: string, appId: string, input: unknown, auth: AuthenticatedSubject) {
    if (auth.client !== 'accesslobby-web') return fail(403, 'first_party_only');
    if (!validId(appId)) return fail(400, 'invalid_id');
    const body = input as Record<string, unknown> | null;
    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length !== 1 ||
        typeof body.favourite !== 'boolean') return fail(400, 'invalid_application_favourite');
    const favourite = body.favourite;
    return this.transaction(auth, async db => {
      // Lock the app before the person, in the same order as the app list, and
      // check the sign-in for both directions. Then read the grant again now
      // that nothing can change it.
      const sql = `SELECT 1 FROM applications a LEFT JOIN application_grants g ON g.application_id=a.id AND g.person_id=$2
        WHERE a.id=$1 AND ${visibleToPerson}`;
      await db.query(`${sql} FOR SHARE OF a`, [appId, personId]);
      await lockRequestAuthentication(db, personId, auth);
      if (favourite) {
        if (!(await db.query(sql, [appId, personId])).rowCount) return fail(404, 'application_not_found');
        await db.query('INSERT INTO person_favourite_applications(person_id,application_id) VALUES($1,$2) ON CONFLICT DO NOTHING', [personId, appId]);
      } else {
        await db.query('DELETE FROM person_favourite_applications WHERE person_id=$1 AND application_id=$2', [personId, appId]);
      }
      await lockRequestAuthentication(db, personId, auth);
      return { contract: applicationFavouriteContract, applicationId: appId.toLowerCase(), favourite };
    });
  }

  async entry(personId: string, clientId: string, auth?: AuthenticatedSubject) {
    if (auth && auth.client !== clientId) return fail(401, 'session_ended');
    return this.transaction(auth, async db => {
      // FOR SHARE also waits for a sign-up change in flight (ADR 033), so no
      // new member is admitted after a close commits.
      const result = await db.query<{ id: string; admission: string; status: string; trust_class: string; signup_open: boolean }>(
        'SELECT id,admission,status,trust_class,signup_open FROM applications WHERE client_id=$1 FOR SHARE', [clientId]);
      const app = result.rows[0];
      if (!app || app.status !== 'active' || app.trust_class !== 'first_party') return fail(403, 'application_unavailable');
      if (auth !== undefined) await lockRequestAuthentication(db, personId, auth);
      else {
        const person = await db.query<{ status: string }>('SELECT status FROM persons WHERE id=$1 FOR SHARE', [personId]);
        if (person.rows[0]?.status !== 'active') return fail(403, 'identity_suspended');
      }
      const grant = app.admission === 'grant_required' ? (await db.query<{ status: string; expires_at: Date | null }>(
        'SELECT status,expires_at FROM application_grants WHERE application_id=$1 AND person_id=$2 FOR SHARE',
        [app.id, personId])).rows[0] : undefined;
      if (auth !== undefined) await lockRequestAuthentication(db, personId, auth);
      if (app.admission === 'grant_required' && (!grant || grant.status !== 'active' ||
          (grant.expires_at !== null && grant.expires_at.getTime() <= Date.now()))) return fail(403, 'application_entry_denied');
      // ADR 033: a closed sign-up keeps out people who have never entered. A
      // current grant is the owner's own invitation, so it still admits.
      const member = await db.query('SELECT 1 FROM application_members WHERE application_id=$1 AND person_id=$2', [app.id, personId]);
      if (!member.rowCount) {
        if (!app.signup_open && app.admission !== 'grant_required') return fail(403, 'application_signup_closed');
        await db.query(`INSERT INTO application_members(application_id,person_id) VALUES($1,$2)
          ON CONFLICT (application_id,person_id) DO NOTHING`, [app.id, personId]);
      }
      return { applicationId: app.id, clientId, admitted: true };
    });
  }

  private async ownedGrantApp(db: PoolClient, appId: string, actor: string) {
    const result = await db.query<{ owner_person_id: string; owner_organization_id: string | null; status: string; trust_class: string; admission: string }>(
      'SELECT owner_person_id, owner_organization_id, status, trust_class, admission FROM applications WHERE id = $1 FOR UPDATE', [appId]);
    const app = result.rows[0];
    if (!app || !await lockApplicationManager(db, app, actor)) return fail(404, 'application_not_found');
    if (app.status !== 'active' || app.trust_class !== 'first_party' || app.admission !== 'grant_required') return fail(409, 'application_grants_unavailable');
  }

  private async grantPeople(db: PoolClient, actor: string, target?: string, auth?: AuthenticatedSubject) {
    // Match the application-first write order. Sort people so owner/target
    // status changes cannot race a grant or create an inverse person lock order.
    const people = await db.query<{ id: string; status: string; session_not_before: string }>(
      'SELECT id,status,session_not_before FROM persons WHERE id=ANY($1::uuid[]) ORDER BY id FOR SHARE', [[...new Set([actor, ...(target ? [target] : [])])]]);
    const owner = people.rows.find(person => person.id === actor.toLowerCase());
    if (!owner) return fail(403, 'application_owner_unavailable');
    await currentGrantOwnerAuthentication(db, actor, owner, auth);
    if (target && people.rows.find(person => person.id === target.toLowerCase())?.status !== 'active') return fail(404, 'person_not_found');
  }

  async grant(actor: string, appId: string, personId: string, expiresAt: unknown, auth?: AuthenticatedSubject) {
    if (!validId(appId) || !validId(personId)) return fail(400, 'invalid_id');
    const expiry = applicationGrantExpiry(expiresAt);
    return this.transaction(auth, async db => {
      await this.ownedGrantApp(db, appId, actor);
      await this.grantPeople(db, actor, personId, auth);
      // Recheck the future boundary after waiting for current authority locks.
      if (expiry && Date.parse(expiry) <= Date.now()) return fail(400, 'invalid_expiry');
      await db.query(`INSERT INTO application_grants (application_id, person_id, status, granted_by, expires_at)
        VALUES ($1,$2,'active',$3,$4) ON CONFLICT (application_id, person_id)
        DO UPDATE SET status = 'active', granted_by = EXCLUDED.granted_by, granted_at = now(), expires_at = EXCLUDED.expires_at, revoked_at = NULL`,
      [appId, personId, actor, expiry ?? null]);
      await this.event(db, appId, actor, 'application.granted', personId);
      await this.ownerAuthentication(db, actor, auth);
      if (expiry && Date.parse(expiry) <= Date.now()) return fail(400, 'invalid_expiry');
      return { applicationId: appId, personId, status: 'active', expiresAt: expiry ?? null };
    });
  }

  async revoke(actor: string, appId: string, personId: string, auth?: AuthenticatedSubject) {
    if (!validId(appId) || !validId(personId)) return fail(400, 'invalid_id');
    return this.transaction(auth, async db => {
      await this.ownedGrantApp(db, appId, actor);
      await this.grantPeople(db, actor, undefined, auth);
      const result = await db.query(`UPDATE application_grants SET status = 'revoked', revoked_at = now()
        WHERE application_id = $1 AND person_id = $2 AND status = 'active' RETURNING person_id`, [appId, personId]);
      if (!result.rows[0]) return fail(404, 'grant_not_found');
      await this.event(db, appId, actor, 'application.revoked', personId);
      await this.ownerAuthentication(db, actor, auth);
      return { applicationId: appId, personId, status: 'revoked' };
    });
  }

  private async event(db: PoolClient, appId: string, actor: string, action: string, target?: string) {
    await db.query('INSERT INTO application_events (application_id, actor_person_id, target_person_id, action) VALUES ($1,$2,$3,$4)',
      [appId, actor, target ?? null, action]);
  }
}
