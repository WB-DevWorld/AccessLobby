import { lockOperatorClientAuthentication } from './operator-authentication.js';
import type { Pool, PoolClient } from 'pg';
import type { AuthenticatedSubject } from './auth.js';
import { isCurrentPersonAuthentication } from './identity.js';
import { validId } from './organizations.js';

export type OperatorRole = 'support_reader' | 'application_reviewer' | 'identity_operator' | 'application_operator';
export type OperatorPermission = 'read' | 'review' | 'people' | 'activate';
export const operatorContract = 'accesslobby.admin.v0.1' as const;
const pageSize = 25;

export class OperatorError extends Error {
  constructor(public readonly status: number, public readonly code: string) { super(code); }
}

const fail = (status: number, code: string): never => { throw new OperatorError(status, code); };
export function adminDirectoryStatus(kind: 'people' | 'organizations' | 'applications', value: unknown): string | null {
  if (value === undefined || value === '') return null;
  const allowed = kind === 'applications' ? ['requested', 'active', 'suspended', 'cancelled'] : ['active', 'suspended'];
  if (typeof value !== 'string' || !allowed.includes(value)) return fail(400, 'invalid_admin_status');
  return value;
}
export const validOperatorRole = (role: unknown): role is OperatorRole =>
  role === 'support_reader' || role === 'application_reviewer' || role === 'identity_operator' || role === 'application_operator';
export const validOperatorReference = (reference: unknown): reference is string =>
  typeof reference === 'string' && /^[A-Za-z0-9._:/-]{4,120}$/.test(reference);

function cursor(value: unknown): string | null {
  if (value === undefined || value === '') return null;
  if (!validId(value)) return fail(400, 'invalid_admin_cursor');
  return value.toLowerCase();
}

function search(value: unknown): string {
  if (value === undefined) return '';
  if (typeof value !== 'string' || value.length > 120 || /[\x00-\x1f\x7f]/.test(value)) {
    return fail(400, 'invalid_admin_search');
  }
  return value.trim();
}

function numericCursor(value: unknown): string | null {
  if (value === undefined || value === '') return null;
  if (typeof value !== 'string' || !/^[1-9][0-9]{0,18}$/.test(value) || BigInt(value) > 9223372036854775807n) {
    return fail(400, 'invalid_admin_cursor');
  }
  return value;
}

const iso = (value: Date): string => value.toISOString();

/** No token/organization role or email can confer platform operator authority. */
export class OperatorStore {
  constructor(private readonly pool: Pool) {}

  /** Person then grant locks match the protected role/status mutation order. */
  async read<T>(personId: string, work: (db: PoolClient) => Promise<T>, auth?: AuthenticatedSubject): Promise<T> {
    if (!validId(personId)) return fail(403, 'operator_access_denied');
    const db = await this.pool.connect();
    try {
      await db.query('BEGIN');
      await db.query("SET LOCAL statement_timeout = '5000ms'");
      await lockOperatorClientAuthentication(db, auth);
      const person = await db.query<{ status: string; session_not_before: string }>(
        'SELECT status,session_not_before FROM persons WHERE id=$1 FOR SHARE', [personId]);
      const grants = await db.query<{ role: string }>(`SELECT role FROM platform_operator_roles
        WHERE person_id=$1 AND revoked_at IS NULL ORDER BY role FOR SHARE`, [personId]);
      if (person.rows[0]?.status !== 'active' || !grants.rows.some(row => validOperatorRole(row.role))) {
        return fail(403, 'operator_access_denied');
      }
      const authenticate = async () => {
        if (!auth) return; // Backward-compatible trusted internal callers.
        if (auth.client !== 'accesslobby-web' || !auth.sid || !Number.isSafeInteger(auth.expiresAt) ||
            auth.expiresAt! <= Math.floor(Date.now() / 1000) ||
            !isCurrentPersonAuthentication({ sessionNotBefore: Number(person.rows[0]!.session_not_before) }, auth)) {
          return fail(401, 'session_ended');
        }
        const link = await db.query('SELECT 1 FROM iam_subject_links WHERE person_id=$1 AND issuer=$2 AND subject=$3',
          [personId, auth.issuer, auth.subject]);
        const ended = await db.query(`SELECT 1 FROM revoked_oidc_sessions
          WHERE issuer=$1 AND sid=$2 AND expires_at>clock_timestamp()`, [auth.issuer, auth.sid]);
        if (!link.rowCount || ended.rowCount || auth.expiresAt! <= Math.floor(Date.now() / 1000)) {
          return fail(401, 'session_ended');
        }
      };
      await authenticate();
      const result = await work(db);
      // Reject an expiry/session ending that completed during a queued read.
      await authenticate();
      await db.query('COMMIT');
      // Read-only work must still refuse disclosure if delivery of the final
      // database reply outlasted the verified bearer. Mutations use their own
      // transaction paths and are not retried or reported undone here.
      if (auth && auth.expiresAt! <= Math.floor(Date.now() / 1000)) return fail(401, 'session_ended');
      return result;
    } catch (error) { await db.query('ROLLBACK'); throw error; }
    finally { db.release(); }
  }

  async require(personId: string, permission: OperatorPermission): Promise<OperatorRole[]> {
    if (!validId(personId)) return fail(403, 'operator_access_denied');
    const result = await this.pool.query<{ role: OperatorRole }>(`SELECT r.role
      FROM platform_operator_roles r JOIN persons p ON p.id = r.person_id
      WHERE r.person_id = $1 AND r.revoked_at IS NULL AND p.status = 'active'
      ORDER BY r.role`, [personId]);
    const roles = result.rows.map(row => row.role).filter(validOperatorRole);
    const needed = { review: 'application_reviewer', people: 'identity_operator', activate: 'application_operator' } as const;
    if (!roles.length || (permission !== 'read' && !roles.includes(needed[permission]))) {
      return fail(403, 'operator_access_denied');
    }
    return roles;
  }

  async access(personId: string, auth?: AuthenticatedSubject) {
    return this.read(personId, async db => {
      const found = await db.query<{ role: OperatorRole }>(`SELECT role FROM platform_operator_roles
        WHERE person_id=$1 AND revoked_at IS NULL ORDER BY role`, [personId]);
      const roles = found.rows.map(row => row.role).filter(validOperatorRole);
      return { contract: operatorContract, roles, capabilities: { read: true as const,
        reviewApplications: roles.includes('application_reviewer'), managePeople: roles.includes('identity_operator'),
        activateApplications: roles.includes('application_operator') } };
    }, auth);
  }

  async people(actorId: string, query?: unknown, after?: unknown, status?: unknown, auth?: AuthenticatedSubject) {
    await this.require(actorId, 'read');
    const q = search(query).toLowerCase();
    if (q && !/^[0-9a-f][0-9a-f-]{3,35}$/.test(q)) return fail(400, 'invalid_admin_search');
    const next = cursor(after);
    const selectedStatus = adminDirectoryStatus('people', status);
    return this.read(actorId, async db => {
      const result = await db.query<{ id: string; status: string; created_at: Date;
        organization_count: number; application_count: number }>(`SELECT p.id, p.status, p.created_at,
        (SELECT count(*)::int FROM organization_memberships m JOIN organizations o ON o.id = m.organization_id
          WHERE m.person_id = p.id AND m.status = 'active' AND o.status = 'active') AS organization_count,
        (SELECT count(*)::int FROM applications a WHERE a.owner_person_id = p.id) AS application_count
        FROM persons p WHERE ($1 = '' OR p.id::text LIKE $1 || '%')
        AND ($2::uuid IS NULL OR p.id > $2::uuid) AND ($3::text IS NULL OR p.status=$3)
        ORDER BY p.id LIMIT $4`, [q, next, selectedStatus, pageSize + 1]);
      const rows = result.rows.slice(0, pageSize);
      return { contract: operatorContract, people: rows.map(row => ({ id: row.id, status: row.status,
        createdAt: iso(row.created_at), organizationCount: row.organization_count, applicationCount: row.application_count })),
        nextCursor: result.rows.length > pageSize ? rows.at(-1)!.id : null };
    }, auth);
  }

  async organizations(actorId: string, query?: unknown, after?: unknown, status?: unknown, auth?: AuthenticatedSubject) {
    await this.require(actorId, 'read');
    const q = search(query);
    const next = cursor(after);
    const selectedStatus = adminDirectoryStatus('organizations', status);
    // Treat percent, underscore and escape as literal name characters.
    const literal = q.replace(/[\\%_]/g, '\\$&');
    return this.read(actorId, async db => {
      const result = await db.query<{ id: string; name: string; status: string; created_at: Date;
        member_count: number; owner_count: number }>(`SELECT o.id, o.name, o.status, o.created_at,
        (SELECT count(*)::int FROM organization_memberships m JOIN persons p ON p.id = m.person_id
          WHERE m.organization_id = o.id AND m.status = 'active' AND p.status = 'active') AS member_count,
        (SELECT count(*)::int FROM organization_memberships m JOIN persons p ON p.id = m.person_id
          WHERE m.organization_id = o.id AND m.status = 'active' AND p.status = 'active' AND m.role = 'owner') AS owner_count
        FROM organizations o WHERE ($1 = '' OR o.name ILIKE '%' || $1 || '%' ESCAPE '\\' OR o.id::text = $2)
        AND ($3::uuid IS NULL OR o.id > $3::uuid) AND ($4::text IS NULL OR o.status=$4)
        ORDER BY o.id LIMIT $5`,
      [literal, q.toLowerCase(), next, selectedStatus, pageSize + 1]);
      const rows = result.rows.slice(0, pageSize);
      return { contract: operatorContract, organizations: rows.map(row => ({ id: row.id, name: row.name,
        status: row.status, createdAt: iso(row.created_at), memberCount: row.member_count, ownerCount: row.owner_count })),
        nextCursor: result.rows.length > pageSize ? rows.at(-1)!.id : null };
    }, auth);
  }

  async audit(actorId: string, after?: unknown) {
    await this.require(actorId, 'read');
    const next = numericCursor(after);
    const result = await this.pool.query<{ id: string; actor_person_id: string | null; action: string;
      target_type: string; target_id: string; reference: string; occurred_at: Date }>(`SELECT id, actor_person_id,
      action, target_type, target_id, reference, occurred_at FROM operator_audit_events
      WHERE ($1::bigint IS NULL OR id < $1::bigint) ORDER BY id DESC LIMIT $2`, [next, pageSize + 1]);
    const rows = result.rows.slice(0, pageSize);
    return { contract: operatorContract, events: rows.map(row => ({ id: row.id, actorPersonId: row.actor_person_id,
      action: row.action, targetType: row.target_type, targetId: row.target_id, reference: row.reference,
      occurredAt: iso(row.occurred_at) })), nextCursor: result.rows.length > pageSize ? rows.at(-1)!.id : null };
  }
}
