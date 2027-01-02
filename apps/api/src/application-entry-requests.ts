import type { Pool, PoolClient } from 'pg';
import { applicationEntryUrl } from './application-launch.js';
import { lockApplicationManager, managedApplicationPredicate } from './application-managers.js';
import { authenticateApplicationOwnerRead, lockApplicationOwnerReadClient } from './application-owner-read.js';
import { ApplicationError } from './applications.js';
import type { AuthenticatedSubject } from './auth.js';
import { parseInviterName } from './inviter-name.js';
import { validId } from './organizations.js';
import { lockRequestAuthentication } from './request-authentication.js';
import { protectedSuspensionClients } from './suspend-app.js';

/**
 * ENT-001. A person whom a restricted app did not let in asks its managers.
 * Nothing here lets anybody in: a manager says yes with the ordinary entry
 * grant, and a grant newer than the question answers it. A question waits for
 * 30 days and then reads as never asked.
 */
export const entryRequestContract = 'accesslobby.entry-request.v0.1' as const;
export const entryRequestsContract = 'accesslobby.entry-requests.v0.1' as const;
export const myEntryRequestsContract = 'accesslobby.my-entry-requests.v0.1' as const;
export const entryRequestDays = 30;
export const askAgainHours = 24;
export const openEntryRequestLimit = 20;
const listLimit = 100;
const fail = (status: number, code: string): never => { throw new ApplicationError(status, code); };

interface AppRow { id: string; client_id: string; name: string; status: string; trust_class: string; admission: string; signup_open: boolean;
  redirect_uri: string; owner_person_id: string; owner_organization_id: string | null }
const columns = 'id,client_id,name,status,trust_class,admission,signup_open,redirect_uri,owner_person_id,owner_organization_id';
/** Still waiting: not declined, not older than 30 days, and no grant since. */
export const waitingEntryRequest = `r.declined_at IS NULL AND r.requested_at>clock_timestamp()-make_interval(days => ${entryRequestDays})
  AND NOT EXISTS (SELECT 1 FROM application_grants g WHERE g.application_id=r.application_id AND g.person_id=r.person_id
    AND (g.granted_at>=r.requested_at OR g.status='active' AND (g.expires_at IS NULL OR g.expires_at>clock_timestamp())))`;

function nameInput(value: unknown): string {
  const body = value as Record<string, unknown> | null;
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).join() !== 'name') return fail(400, 'invalid_entry_request');
  let name: string | null = null;
  try { name = parseInviterName(body.name); } catch { /* Refused below. */ }
  return name ?? fail(400, 'invalid_entry_request');
}

export class ApplicationEntryRequestStore {
  constructor(private readonly pool: Pool) {}

  private async transaction<T>(work: (db: PoolClient) => Promise<T>): Promise<T> {
    const db = await this.pool.connect();
    try {
      await db.query('BEGIN');
      await db.query("SET LOCAL statement_timeout='5000ms'");
      const result = await work(db);
      await db.query('COMMIT');
      return result;
    } catch (error) { await db.query('ROLLBACK').catch(() => {}); throw error; }
    finally { db.release(); }
  }

  /** The app's name is already public to anyone who has its client ID: its sign-in and help pages show it. */
  private async asker<T>(personId: string, clientId: string, auth: AuthenticatedSubject, work: (db: PoolClient, app: AppRow) => Promise<T>): Promise<T> {
    if (auth.client !== 'accesslobby-web') return fail(403, 'first_party_only');
    if (!/^[a-z0-9_-]{1,80}$/.test(clientId) || protectedSuspensionClients.has(clientId)) return fail(404, 'application_not_found');
    return this.transaction(async db => {
      // The app before the person, like every writer of grants.
      const app = (await db.query<AppRow>(`SELECT ${columns} FROM applications WHERE client_id=$1 AND status='active'
        AND trust_class='first_party' AND NOT test_only FOR SHARE`, [clientId])).rows[0];
      await lockRequestAuthentication(db, personId, auth);
      if (!app) return fail(404, 'application_not_found');
      const result = await work(db, app);
      await lockRequestAuthentication(db, personId, auth);
      return result;
    });
  }

  private async view(db: PoolClient, app: AppRow, personId: string) {
    const row = (await db.query<{ let_in: boolean; member: boolean; launch_url: string | null; waiting: boolean | null; name: string | null;
      requested_at: Date | null; declined_at: Date | null; ask_again_at: Date | null; may_ask: boolean }>(`SELECT
        EXISTS (SELECT 1 FROM application_grants g WHERE g.application_id=a.id AND g.person_id=$2 AND g.status='active'
          AND (g.expires_at IS NULL OR g.expires_at>clock_timestamp())) AS let_in,
        EXISTS (SELECT 1 FROM application_members m WHERE m.application_id=a.id AND m.person_id=$2) AS member,
        (SELECT l.launch_url FROM application_launches l WHERE l.application_id=a.id) AS launch_url,
        (${waitingEntryRequest}) AS waiting,r.name,r.requested_at,r.declined_at,r.declined_at+make_interval(hours => ${askAgainHours}) AS ask_again_at,
        COALESCE(r.declined_at+make_interval(hours => ${askAgainHours})<=clock_timestamp(),true) AS may_ask
      FROM applications a LEFT JOIN application_entry_requests r ON r.application_id=a.id AND r.person_id=$2 WHERE a.id=$1`, [app.id, personId])).rows[0]!;
    const open = app.admission === 'authenticated_open' && (app.signup_open || row.member);
    const state = row.let_in || open ? 'open' : app.admission === 'authenticated_open' ? 'closed'
      : row.requested_at && row.waiting ? 'waiting' : row.may_ask ? 'can_ask' : 'declined';
    return { contract: entryRequestContract, application: { clientId: app.client_id, name: app.name }, personId: personId.toLowerCase(), state,
      ...(state === 'waiting' ? { name: row.name!, requestedAt: row.requested_at!.toISOString() } : {}),
      ...(state === 'declined' ? { askAgainAt: row.ask_again_at!.toISOString() } : {}),
      ...(state === 'open' ? { launchUrl: applicationEntryUrl(row.launch_url, app.redirect_uri) } : {}) };
  }

  mine(personId: string, clientId: string, auth: AuthenticatedSubject) {
    return this.asker(personId, clientId, auth, (db, app) => this.view(db, app, personId));
  }

  /** Body `{ "name": "…" }`. Asking again while waiting only corrects the name. */
  async ask(personId: string, clientId: string, input: unknown, auth: AuthenticatedSubject) {
    const name = nameInput(input);
    return this.asker(personId, clientId, auth, async (db, app) => {
      // One person's questions wait for each other, so the limit cannot be passed by sending many at once.
      await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`application-entry-request:${personId.toLowerCase()}`]);
      const now = await this.view(db, app, personId);
      if (now.state === 'waiting') {
        await db.query('UPDATE application_entry_requests SET name=$3 WHERE application_id=$1 AND person_id=$2', [app.id, personId, name]);
      } else if (now.state === 'can_ask') {
        const open = await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM application_entry_requests r WHERE r.person_id=$1 AND ${waitingEntryRequest}`, [personId]);
        if (open.rows[0]!.n >= openEntryRequestLimit) return fail(429, 'too_many_entry_requests');
        await db.query(`INSERT INTO application_entry_requests(application_id,person_id,name) VALUES($1,$2,$3) ON CONFLICT (application_id,person_id)
          DO UPDATE SET name=EXCLUDED.name,requested_at=clock_timestamp(),declined_at=NULL`, [app.id, personId, name]);
      } else return fail(409, now.state === 'open' ? 'entry_already_open' : now.state === 'declined' ? 'entry_request_declined' : 'application_signup_closed');
      return this.view(db, app, personId);
    });
  }

  /** A question belongs to the person who asked, so they can take it back. The row goes, and the typed name with it. */
  async withdraw(personId: string, clientId: string, auth: AuthenticatedSubject) {
    return this.asker(personId, clientId, auth, async (db, app) => {
      const gone = await db.query(`DELETE FROM application_entry_requests r WHERE r.application_id=$1 AND r.person_id=$2 AND ${waitingEntryRequest}`, [app.id, personId]);
      if (!gone.rowCount) return fail(409, 'entry_request_not_waiting');
      return this.view(db, app, personId);
    });
  }

  /** Everything this person still waits for, newest first, so a question can be found again without its link. */
  async waiting(personId: string, auth: AuthenticatedSubject) {
    if (auth.client !== 'accesslobby-web') return fail(403, 'first_party_only');
    return this.transaction(async db => {
      await lockRequestAuthentication(db, personId, auth);
      const rows = (await db.query<{ client_id: string; name: string; requested_at: Date }>(`SELECT a.client_id,a.name,r.requested_at
        FROM application_entry_requests r JOIN applications a ON a.id=r.application_id
        WHERE r.person_id=$1 AND a.status='active' AND a.trust_class='first_party' AND a.admission='grant_required' AND NOT a.test_only
          AND ${waitingEntryRequest} ORDER BY r.requested_at DESC,a.id LIMIT ${openEntryRequestLimit}`, [personId])).rows;
      return { contract: myEntryRequestsContract, waiting: rows.map(row => ({ clientId: row.client_id, name: row.name, requestedAt: row.requested_at.toISOString() })) };
    });
  }

  private async managed<T>(manager: string, appId: string, auth: AuthenticatedSubject, work: (db: PoolClient, app: AppRow) => Promise<T>): Promise<T> {
    if (!validId(manager) || !validId(appId)) return fail(404, 'application_not_found');
    return this.transaction(async db => {
      await lockApplicationOwnerReadClient(db, auth);
      const app = (await db.query<AppRow>(`SELECT ${columns} FROM applications WHERE id=$1 AND ${managedApplicationPredicate('applications', '$2')} FOR SHARE`,
        [appId, manager])).rows[0];
      if (!app || !await lockApplicationManager(db, app, manager)) return fail(404, 'application_not_found');
      await authenticateApplicationOwnerRead(db, manager, auth);
      if (app.status !== 'active' || app.trust_class !== 'first_party' || app.admission !== 'grant_required') return fail(409, 'application_grants_unavailable');
      const result = await work(db, app);
      await authenticateApplicationOwnerRead(db, manager, auth);
      return result;
    });
  }

  /** Who waits, oldest first, and the names of people who asked and were let in. Only people who asked appear by name. */
  list(manager: string, appId: string, auth: AuthenticatedSubject) {
    return this.managed(manager, appId, auth, async (db, app) => {
      const rows = (await db.query<{ person_id: string; name: string; requested_at: Date }>(`SELECT r.person_id,r.name,r.requested_at FROM application_entry_requests r
        JOIN persons p ON p.id=r.person_id AND p.status='active' WHERE r.application_id=$1 AND ${waitingEntryRequest} ORDER BY r.requested_at,r.person_id LIMIT $2`,
      [app.id, listLimit + 1])).rows;
      const named = (await db.query<{ person_id: string; name: string }>(`SELECT r.person_id,r.name FROM application_entry_requests r
        JOIN application_grants g ON g.application_id=r.application_id AND g.person_id=r.person_id AND g.granted_at>=r.requested_at
        WHERE r.application_id=$1 AND r.name IS NOT NULL ORDER BY r.person_id LIMIT 1000`, [app.id])).rows;
      return { contract: entryRequestsContract, applicationId: app.id, truncated: rows.length > listLimit,
        waiting: rows.slice(0, listLimit).map(row => ({ personId: row.person_id, name: row.name, requestedAt: row.requested_at.toISOString() })),
        letIn: named.map(row => ({ personId: row.person_id, name: row.name })) };
    });
  }

  /** "No" for now. The typed name goes with it; the person may ask again after a day. */
  async decline(manager: string, appId: string, personId: string, auth: AuthenticatedSubject) {
    if (!validId(personId)) return fail(404, 'entry_request_not_found');
    return this.managed(manager, appId, auth, async (db, app) => {
      const changed = await db.query(`UPDATE application_entry_requests r SET name=NULL,declined_at=clock_timestamp()
        WHERE r.application_id=$1 AND r.person_id=$2 AND ${waitingEntryRequest}`, [app.id, personId]);
      if (!changed.rowCount) return fail(404, 'entry_request_not_found');
      await db.query(`INSERT INTO application_events(application_id,actor_person_id,target_person_id,action)
        VALUES($1,$2,$3,'application.entry_declined')`, [app.id, manager, personId]);
      return { contract: entryRequestsContract, applicationId: app.id, personId: personId.toLowerCase(), declined: true as const };
    });
  }
}
