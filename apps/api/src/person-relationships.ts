import { lockOperatorClientAuthentication } from './operator-authentication.js';
import type { Pool, PoolClient } from 'pg';
import type { AuthenticatedSubject } from './auth.js';
import { isCurrentPersonAuthentication } from './identity.js';
import { OperatorError, OperatorStore, operatorContract, validOperatorRole } from './operators.js';
import { validId } from './organizations.js';

const pageSize = 25;
type PersonStatus = 'active' | 'suspended';

/** Exact query keys keep repeated or structured input from silently widening a read. */
function cursor(value: unknown): string | null {
  if (value === undefined) return null;
  if (typeof value !== 'object' || value === null || Array.isArray(value) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(value))) {
    throw new OperatorError(400, 'invalid_admin_query');
  }
  const query = value as Record<string, unknown>;
  if (Object.keys(query).some(key => key !== 'after')) throw new OperatorError(400, 'invalid_admin_query');
  if (query.after === undefined || query.after === '') return null;
  if (!validId(query.after)) throw new OperatorError(400, 'invalid_admin_cursor');
  return query.after.toLowerCase();
}

/** Stored person relationships only; membership and ownership confer no operator authority. */
export class PersonRelationshipsStore {
  constructor(private readonly pool: Pool, private readonly operators: OperatorStore) {}

  async memberships(actorId: string, targetId: unknown, query?: unknown, auth?: AuthenticatedSubject) {
    return this.read(actorId, targetId, query, auth, async (db, personId, after) => {
      const found = await db.query<{ organization_id: string; organization_name: string; organization_status: PersonStatus;
        role: 'owner' | 'administrator' | 'member'; status: 'active' | 'left' | 'removed'; joined_at: Date; ended_at: Date | null }>(
        `SELECT m.organization_id, o.name AS organization_name, o.status AS organization_status,
          m.role, m.status, m.joined_at, m.ended_at
        FROM (SELECT DISTINCT ON (organization_id) * FROM organization_memberships WHERE person_id=$1
          ORDER BY organization_id, joined_at DESC, id DESC) m JOIN organizations o ON o.id=m.organization_id
        WHERE ($2::uuid IS NULL OR m.organization_id>$2::uuid)
        ORDER BY m.organization_id LIMIT $3`, [personId, after, pageSize + 1]);
      const rows = found.rows.slice(0, pageSize);
      return { contract: operatorContract, personId, memberships: rows.map(row => ({ organizationId: row.organization_id,
        organizationName: row.organization_name, organizationStatus: row.organization_status, role: row.role,
        membershipStatus: row.status, joinedAt: row.joined_at.toISOString(), endedAt: row.ended_at?.toISOString() ?? null })),
        nextCursor: found.rows.length > pageSize ? rows.at(-1)!.organization_id : null };
    });
  }

  async applications(actorId: string, targetId: unknown, query?: unknown, auth?: AuthenticatedSubject) {
    return this.read(actorId, targetId, query, auth, async (db, personId, after) => {
      const found = await db.query<{ id: string; client_id: string; name: string;
        status: 'requested' | 'active' | 'suspended' | 'cancelled'; trust_class: 'unreviewed' | 'first_party' | 'external';
        visibility: 'discoverable' | 'hidden'; admission: 'authenticated_open' | 'grant_required'; created_at: Date; activated_at: Date | null }>(
        `SELECT id, client_id, name, status, trust_class, visibility, admission, created_at, activated_at
        FROM applications WHERE owner_person_id=$1 AND ($2::uuid IS NULL OR id>$2::uuid)
        ORDER BY id LIMIT $3`, [personId, after, pageSize + 1]);
      const rows = found.rows.slice(0, pageSize);
      return { contract: operatorContract, personId, applications: rows.map(row => ({ id: row.id, clientId: row.client_id,
        name: row.name, status: row.status, trustClass: row.trust_class, visibility: row.visibility, admission: row.admission,
        createdAt: row.created_at.toISOString(), activatedAt: row.activated_at?.toISOString() ?? null })),
        nextCursor: found.rows.length > pageSize ? rows.at(-1)!.id : null };
    });
  }

  private async read<T>(actorId: string, targetId: unknown, query: unknown, auth: AuthenticatedSubject | undefined,
    work: (db: PoolClient, personId: string, after: string | null) => Promise<T>): Promise<T> {
    await this.operators.require(actorId, 'read');
    const db = await this.pool.connect();
    try {
      await db.query('BEGIN');
      await db.query("SET LOCAL statement_timeout = '5000ms'");
      await lockOperatorClientAuthentication(db, auth);
      // Match protected role changes: actor first, then grants, held through selection.
      const actor = await db.query<{ status: PersonStatus; session_not_before: string }>('SELECT status,session_not_before FROM persons WHERE id=$1 FOR SHARE', [actorId]);
      const grants = await db.query<{ role: string }>(`SELECT role FROM platform_operator_roles
        WHERE person_id=$1 AND revoked_at IS NULL ORDER BY role FOR SHARE`, [actorId]);
      if (actor.rows[0]?.status !== 'active' || !grants.rows.some(row => validOperatorRole(row.role))) {
        throw new OperatorError(403, 'operator_access_denied');
      }
      if (!auth || auth.client !== 'accesslobby-web' || !auth.sid || !Number.isSafeInteger(auth.expiresAt) ||
          auth.expiresAt! <= Math.floor(Date.now() / 1000) ||
          !isCurrentPersonAuthentication({ sessionNotBefore: Number(actor.rows[0].session_not_before) }, auth)) {
        throw new OperatorError(401, 'session_ended');
      }
      const link = await db.query('SELECT 1 FROM iam_subject_links WHERE person_id=$1 AND issuer=$2 AND subject=$3', [actorId, auth.issuer, auth.subject]);
      const revoked = await db.query(`SELECT 1 FROM revoked_oidc_sessions
        WHERE issuer=$1 AND sid=$2 AND expires_at>clock_timestamp() AND ($3::bigint IS NULL OR ended_at>=to_timestamp($3))`, [auth.issuer, auth.sid, auth.authTime ?? null]);
      if (!link.rowCount || revoked.rowCount) throw new OperatorError(401, 'session_ended');
      if (!validId(targetId)) throw new OperatorError(404, 'person_not_found');
      const personId = targetId.toLowerCase();
      const target = await db.query('SELECT id FROM persons WHERE id=$1', [personId]);
      if (!target.rowCount) throw new OperatorError(404, 'person_not_found');
      const result = await work(db, personId, cursor(query));
      // A bounded SELECT may still wait on another transaction. Authenticate its
      // completion too; the person and role locks cannot keep a bearer alive.
      if (auth.expiresAt! <= Math.floor(Date.now() / 1000)) throw new OperatorError(401, 'session_ended');
      const ended = await db.query(`SELECT 1 FROM revoked_oidc_sessions
        WHERE issuer=$1 AND sid=$2 AND expires_at>clock_timestamp() AND ($3::bigint IS NULL OR ended_at>=to_timestamp($3))`, [auth.issuer, auth.sid, auth.authTime ?? null]);
      if (ended.rowCount || auth.expiresAt! <= Math.floor(Date.now() / 1000)) throw new OperatorError(401, 'session_ended');
      await db.query('COMMIT');
      return result;
    } catch (error) { await db.query('ROLLBACK'); throw error; }
    finally { db.release(); }
  }
}
