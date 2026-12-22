import type { Pool } from 'pg';
import type { AuthenticatedSubject } from './auth.js';
import { ApplicationError } from './applications.js';
import { validId } from './organizations.js';
import { authenticateApplicationOwnerRead, lockApplicationOwnerReadClient } from './application-owner-read.js';
import { managedApplicationPredicate } from './application-managers.js';

export const ownedApplicationPageContract = 'accesslobby.owned-applications-page.v0.1' as const;
export const ownedApplicationPageSize = 25;
const statuses = ['requested', 'active', 'suspended', 'cancelled'] as const;
type Status = typeof statuses[number];
export interface OwnedApplicationPageQuery { q: string; status: Status | null; after: string | null }

export function parseOwnedApplicationPageQuery(value: unknown): OwnedApplicationPageQuery {
  const fail = (): never => { throw new ApplicationError(400, 'invalid_owned_application_query'); };
  if (!value || typeof value !== 'object' || Array.isArray(value)) return fail();
  const query = value as Record<string, unknown>;
  if (Object.keys(query).some(key => !['q', 'status', 'after'].includes(key))) return fail();
  const { q, status, after } = query;
  if ((q !== undefined && (typeof q !== 'string' || q.length > 120 || /[\x00-\x1f\x7f]/.test(q))) ||
      (status !== undefined && (typeof status !== 'string' || (status !== '' && !statuses.includes(status as Status)))) ||
      (after !== undefined && (typeof after !== 'string' || (after !== '' && !validId(after))))) return fail();
  return { q: typeof q === 'string' ? q.trim() : '', status: status ? status as Status : null,
    after: typeof after === 'string' && after ? after.toLowerCase() : null };
}

interface ApplicationRow {
  id: string; client_id: string; name: string; platform: 'web' | 'wordpress'; status: Status;
  visibility: 'discoverable' | 'hidden'; admission: 'authenticated_open' | 'grant_required'; created_at: Date;
}

/** Bounded portfolio; legacy /applications/mine deliberately retains its contract. */
export class OwnedApplicationPageStore {
  constructor(private readonly pool: Pool) {}

  async list(owner: string, value: unknown, actor: AuthenticatedSubject) {
    if (!validId(owner)) throw new ApplicationError(401, 'session_ended');
    const query = parseOwnedApplicationPageQuery(value);
    const search = query.q.replace(/[\\%_]/g, '\\$&');
    const db = await this.pool.connect();
    try {
      await db.query('BEGIN');
      await db.query("SET LOCAL statement_timeout='5000ms'");
      await lockApplicationOwnerReadClient(db, actor);
      await authenticateApplicationOwnerRead(db, owner, actor);
      if (query.after) {
        const anchor = (await db.query<{ id: string }>(`SELECT id FROM applications
          WHERE ${managedApplicationPredicate('applications', '$1')} AND id=$2 AND ($3::text IS NULL OR status=$3)
            AND ($4::text='' OR name ILIKE '%' || $4 || '%' ESCAPE '\\' OR client_id ILIKE '%' || $4 || '%' ESCAPE '\\')`,
        [owner, query.after, query.status, search])).rows[0];
        if (!anchor) throw new ApplicationError(400, 'invalid_owned_application_cursor');
      }
      const result = await db.query<ApplicationRow>(`SELECT id,client_id,name,platform,status,visibility,admission,created_at
        FROM applications WHERE ${managedApplicationPredicate('applications', '$1')} AND ($2::text IS NULL OR status=$2)
          AND ($3::text='' OR name ILIKE '%' || $3 || '%' ESCAPE '\\' OR client_id ILIKE '%' || $3 || '%' ESCAPE '\\')
          AND ($4::uuid IS NULL OR id>$4::uuid)
        ORDER BY id ASC LIMIT $5`,
      [owner, query.status, search, query.after, ownedApplicationPageSize + 1]);
      await authenticateApplicationOwnerRead(db, owner, actor);
      const rows = result.rows.slice(0, ownedApplicationPageSize);
      const response = { contract: ownedApplicationPageContract,
        applications: rows.map(row => ({ id: row.id, clientId: row.client_id, name: row.name, platform: row.platform,
          status: row.status, visibility: row.visibility, admission: row.admission, createdAt: row.created_at.toISOString() })),
        nextCursor: result.rows.length > ownedApplicationPageSize ? rows.at(-1)!.id : null,
        query: { q: query.q, status: query.status } };
      await db.query('COMMIT');
      return response;
    } catch (error) { await db.query('ROLLBACK'); throw error; }
    finally { db.release(); }
  }
}
