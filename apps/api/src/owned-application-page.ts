import type { Pool } from 'pg';
import type { AuthenticatedSubject } from './auth.js';
import { ApplicationError } from './applications.js';
import { answerableRequests } from './application-requests.js';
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
          WHERE ${managedApplicationPredicate('applications', '$1')} AND NOT test_only AND id=$2 AND ($3::text IS NULL OR status=$3)
            AND ($4::text='' OR name ILIKE '%' || $4 || '%' ESCAPE '\\' OR client_id ILIKE '%' || $4 || '%' ESCAPE '\\')`,
        [owner, query.after, query.status, search])).rows[0];
        if (!anchor) throw new ApplicationError(400, 'invalid_owned_application_cursor');
      }
      const result = await db.query<ApplicationRow & { organization_id: string | null; organization_name: string | null }>(
        `SELECT id,client_id,name,platform,status,visibility,admission,created_at,owner_organization_id AS organization_id,
          (SELECT o.name FROM organizations o WHERE o.id=applications.owner_organization_id) AS organization_name
        FROM applications WHERE ${managedApplicationPredicate('applications', '$1')} AND NOT test_only AND ($2::text IS NULL OR status=$2)
          AND ($3::text='' OR name ILIKE '%' || $3 || '%' ESCAPE '\\' OR client_id ILIKE '%' || $3 || '%' ESCAPE '\\')
          AND ($4::uuid IS NULL OR id>$4::uuid)
        ORDER BY id ASC LIMIT $5`,
      [owner, query.status, search, query.after, ownedApplicationPageSize + 1]);
      // OWN-001: organizations the person may register an app for (owner or administrator), for the page's form.
      const registrable = (await db.query<{ id: string; name: string }>(`SELECT o.id,o.name FROM organization_memberships m
        JOIN organizations o ON o.id=m.organization_id WHERE m.person_id=$1 AND m.status='active'
          AND m.role IN ('owner','administrator') AND o.status='active' ORDER BY o.name,o.id LIMIT 50`, [owner])).rows;
      // NOTE-002: how many requests wait for this person's answer, in all their apps.
      const waiting = (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM (${answerableRequests('$1')}) q`, [owner])).rows[0]!.n;
      await authenticateApplicationOwnerRead(db, owner, actor);
      const rows = result.rows.slice(0, ownedApplicationPageSize);
      const response = { contract: ownedApplicationPageContract,
        applications: rows.map(row => ({ id: row.id, clientId: row.client_id, name: row.name, platform: row.platform,
          status: row.status, visibility: row.visibility, admission: row.admission, createdAt: row.created_at.toISOString(),
          organization: row.organization_id ? { id: row.organization_id, name: row.organization_name } : null })),
        registrationOrganizations: registrable.map(org => ({ id: org.id, name: org.name })),
        waitingRequests: waiting,
        nextCursor: result.rows.length > ownedApplicationPageSize ? rows.at(-1)!.id : null,
        query: { q: query.q, status: query.status } };
      await db.query('COMMIT');
      return response;
    } catch (error) { await db.query('ROLLBACK'); throw error; }
    finally { db.release(); }
  }
}
