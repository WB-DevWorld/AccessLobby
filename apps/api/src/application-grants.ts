import type { Pool } from 'pg';
import { lockApplicationManager } from './application-managers.js';
import { ApplicationError, currentGrantOwnerAuthentication, lockApplicationOwnerClientAuthentication } from './applications.js';
import { validId } from './organizations.js';
import { afterPerson, nameOrder, nameSearch } from './person-names.js';
import type { AuthenticatedSubject } from './auth.js';

export const applicationGrantsContract = 'accesslobby.application-grants.v0.1' as const;
export const applicationGrantsCsvFilename = 'app-entry-grants.csv';
export const applicationGrantsExportLimit = 1000;
export const applicationGrantsCsvByteLimit = 1024 * 1024;
export const applicationGrantsCsvHeader = '"personId","personStatus","grantStatus","effectiveStatus","grantedAt","grantedByPersonId","expiresAt","revokedAt","entryAllowed","name"';
const pageSize = 25;
const fail = (status: number, code: string): never => { throw new ApplicationError(status, code); };

interface ExportRow { person_id: string; person_status: 'active' | 'suspended'; status: 'active' | 'revoked';
  granted_at: Date; granted_by: string; expires_at: Date | null; revoked_at: Date | null; name: string | null }
/** NAM-002: the names an app's managers may see. A person who signed in to the app and is still connected already gave it
 * the name on their account; one who asked to be let in typed a name for these managers. Anyone else stays unnamed, so
 * that typing an ID never tells who it belongs to. $1 is the app. */
const grantNames = `SELECT g.person_id,c.person_id IS NOT NULL AS signed_in,COALESCE(n.name,r.name) AS name FROM application_grants g
  JOIN applications a ON a.id=g.application_id
  LEFT JOIN person_application_connections c ON c.person_id=g.person_id AND c.client_id=a.client_id AND c.disconnected_at IS NULL
  LEFT JOIN person_names n ON n.person_id=c.person_id
  LEFT JOIN application_entry_requests r ON r.application_id=g.application_id AND r.person_id=g.person_id AND g.granted_at>=r.requested_at
  WHERE g.application_id=$1`;
/** Fully quoted UTF-8 CSV. Neutralize expressions even after invisible whitespace. */
export function applicationGrantCsvCell(value: string | null): string {
  const text = value ?? '';
  const safe = /^[\s\p{Cc}\p{Cf}]*[=+\-@]/u.test(text) ? `'${text}` : text;
  return `"${safe.replaceAll('"', '""')}"`;
}
export function applicationGrantRowsCsv(rows: readonly ExportRow[], now = Date.now()): string {
  if (rows.length > applicationGrantsExportLimit) throw new Error('Grant export row limit exceeded');
  const lines = rows.map(row => {
    const effective = row.status === 'revoked' ? 'revoked' : row.expires_at !== null && row.expires_at.getTime() <= now ? 'expired' : 'active';
    return [row.person_id, row.person_status, row.status, effective, row.granted_at.toISOString(), row.granted_by,
      row.expires_at?.toISOString() ?? null, row.revoked_at?.toISOString() ?? null,
      String(row.person_status === 'active' && effective === 'active'), row.name].map(applicationGrantCsvCell).join(',');
  });
  const csv = [applicationGrantsCsvHeader, ...lines].join('\r\n') + '\r\n';
  if (Buffer.byteLength(csv, 'utf8') > applicationGrantsCsvByteLimit) throw new Error('Grant export byte limit exceeded');
  return csv;
}

/** App owners inspect their own stored grants; platform/organization roles confer no authority here. */
export class ApplicationGrantsStore {
  constructor(private readonly pool: Pool) {}

  /** First 1000 stored assignments in person-ID order; not an unbounded or historical snapshot. */
  async export(actor: string, appId: string, auth: AuthenticatedSubject) {
    if (!validId(actor) || !validId(appId)) return fail(404, 'application_not_found');
    if (!auth) return fail(401, 'session_ended');
    const db = await this.pool.connect();
    try {
      await db.query('BEGIN');
      await db.query("SET LOCAL statement_timeout='5000ms'");
      await lockApplicationOwnerClientAuthentication(db, auth);
      const app = (await db.query<{ owner_person_id: string; owner_organization_id: string | null; status: string; trust_class: string; admission: string }>(
        'SELECT owner_person_id,owner_organization_id,status,trust_class,admission FROM applications WHERE id=$1 FOR SHARE', [appId])).rows[0];
      if (!app || !await lockApplicationManager(db, app, actor)) return fail(404, 'application_not_found');
      const owner = (await db.query<{ status: string; session_not_before: string }>(
        'SELECT status,session_not_before FROM persons WHERE id=$1 FOR SHARE', [actor])).rows[0];
      if (!owner) return fail(403, 'application_owner_unavailable');
      await currentGrantOwnerAuthentication(db, actor, owner, auth);
      if (app.status !== 'active' || app.trust_class !== 'first_party' || app.admission !== 'grant_required') return fail(409, 'application_grants_unavailable');
      const found = (await db.query<ExportRow>(`WITH named AS (${grantNames}) SELECT g.person_id,p.status AS person_status,g.status,g.granted_at,g.granted_by,g.expires_at,g.revoked_at,s.name
        FROM application_grants g JOIN persons p ON p.id=g.person_id JOIN named s ON s.person_id=g.person_id WHERE g.application_id=$1
        ORDER BY g.person_id LIMIT $2 FOR SHARE OF g`, [appId, applicationGrantsExportLimit + 1])).rows;
      const rows = found.slice(0, applicationGrantsExportLimit);
      // A table/row wait can outlive a session even while the owner person is
      // locked. Session ending does not need that person lock; recheck it now.
      await currentGrantOwnerAuthentication(db, actor, owner, auth);
      if (!Number.isSafeInteger(auth.expiresAt) || auth.expiresAt! <= Math.floor(Date.now() / 1000)) return fail(401, 'session_ended');
      await db.query('COMMIT');
      // Delivery of the commit reply can cross either the bearer deadline or
      // a grant deadline. Do not disclose an expired session's export, or
      // project a now-expired grant as currently permitting entry.
      if (auth.expiresAt! <= Math.floor(Date.now() / 1000)) return fail(401, 'session_ended');
      return { csv: applicationGrantRowsCsv(rows), count: rows.length, truncated: found.length > applicationGrantsExportLimit };
    } catch (error) { await db.query('ROLLBACK'); throw error; }
    finally { db.release(); }
  }

  async list(actor: string, appId: string, after?: unknown, auth?: AuthenticatedSubject, q?: unknown) {
    if (!validId(actor) || !validId(appId)) return fail(404, 'application_not_found');
    const db = await this.pool.connect();
    try {
      await db.query('BEGIN');
      await db.query("SET LOCAL statement_timeout='5000ms'");
      await lockApplicationOwnerClientAuthentication(db, auth);
      const app = (await db.query<{ id: string; client_id: string; name: string; status: string; trust_class: string; admission: string; owner_person_id: string; owner_organization_id: string | null }>(
        'SELECT id,client_id,name,status,trust_class,admission,owner_person_id,owner_organization_id FROM applications WHERE id=$1 FOR SHARE', [appId])).rows[0];
      if (!app || !await lockApplicationManager(db, app, actor)) return fail(404, 'application_not_found');
      const owner = (await db.query<{ status: string; session_not_before: string }>('SELECT status,session_not_before FROM persons WHERE id=$1 FOR SHARE', [actor])).rows[0];
      if (!owner) return fail(403, 'application_owner_unavailable');
      await currentGrantOwnerAuthentication(db, actor, owner, auth);
      if (app.status !== 'active' || app.trust_class !== 'first_party' || app.admission !== 'grant_required') return fail(409, 'application_grants_unavailable');
      if (after !== undefined && !validId(after)) return fail(400, 'invalid_grant_cursor');
      if (q !== undefined && (typeof q !== 'string' || [...q.trim()].length < 2 || [...q].length > 80 || /[\x00-\x1f\x7f]/.test(q))) return fail(400, 'invalid_grant_search');
      const wanted = typeof q === 'string' ? q.trim() : null, prefix = wanted && /^[0-9a-f][0-9a-f-]{3,35}$/i.test(wanted) ? wanted.toLowerCase() : null;
      const result = await db.query<{ person_id: string; person_status: 'active' | 'suspended'; status: 'active' | 'revoked';
        granted_at: Date; granted_by: string; expires_at: Date | null; revoked_at: Date | null; name: string | null; signed_in: boolean }>(`WITH named AS (${grantNames}) SELECT g.person_id,p.status AS person_status,
        g.status,g.granted_at,g.granted_by,g.expires_at,g.revoked_at,s.name,s.signed_in
        FROM application_grants g JOIN persons p ON p.id=g.person_id JOIN named s ON s.person_id=g.person_id
        WHERE g.application_id=$1 AND ${afterPerson('$2', 's.name', 'g.person_id', 'named')}
          AND ($4::text IS NULL OR s.name ILIKE $4 ESCAPE '\\' OR g.person_id::text LIKE $5 || '%')
        ORDER BY ${nameOrder('s.name', 'g.person_id')} LIMIT $3`, [appId, after ?? null, pageSize + 1, wanted ? nameSearch(wanted) : null, prefix]);
      const rows = result.rows.slice(0, pageSize);
      await currentGrantOwnerAuthentication(db, actor, owner, auth);
      await db.query('COMMIT');
      // A queued authentication reply or commit can cross the stored deadline.
      // Present expiry at completion, while leaving recorded status unchanged.
      const now = Date.now();
      return { contract: applicationGrantsContract, application: { id: app.id, clientId: app.client_id, name: app.name,
        status: 'active' as const, trustClass: 'first_party' as const, admission: 'grant_required' as const },
        grants: rows.map(row => ({ personId: row.person_id, name: row.name, signedIn: row.signed_in, personStatus: row.person_status, status: row.status,
          grantedAt: row.granted_at.toISOString(), grantedByPersonId: row.granted_by, expiresAt: row.expires_at?.toISOString() ?? null,
          revokedAt: row.revoked_at?.toISOString() ?? null,
          expired: row.status === 'active' && row.expires_at !== null && row.expires_at.getTime() <= now })),
        nextCursor: result.rows.length > pageSize ? rows.at(-1)!.person_id : null };
    } catch (error) { await db.query('ROLLBACK'); throw error; }
    finally { db.release(); }
  }
}
