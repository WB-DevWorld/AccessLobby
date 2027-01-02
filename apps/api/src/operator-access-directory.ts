import { currentOperatorRole } from './operator-role-status.js';
import { lockOperatorClientAuthentication } from './operator-authentication.js';
import type { Pool } from 'pg';
import type { AuthenticatedSubject } from './auth.js';
import { isCurrentPersonAuthentication } from './identity.js';
import { OperatorError, validOperatorRole, type OperatorRole } from './operators.js';
import { validId } from './organizations.js';
import { afterPerson, nameOrder, nameSearch } from './person-names.js';

export const operatorAccessDirectoryContract = 'accesslobby.operator-directory.v0.1' as const;
const fail = (status: number, code: string): never => { throw new OperatorError(status, code); };
interface Grant { role: OperatorRole; grantedAt: string; revokedAt: string | null; expiresAt: string | null; ended: boolean; grantReference: string; revokeReference: string | null }

function parameters(value: unknown) {
  if (value === undefined) value = {};
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).some(key => !['q', 'after', 'role', 'state'].includes(key))) return fail(400, 'invalid_operator_directory_query');
  const query = value as Record<string, unknown>;
  if (Object.values(query).some(item => typeof item !== 'string' || item.length > 120 || /[\x00-\x1f\x7f]/.test(item))) return fail(400, 'invalid_operator_directory_query');
  const q = typeof query.q === 'string' ? query.q.trim() : '';
  if (q && [...q].length < 2) return fail(400, 'invalid_operator_directory_query');
  const role = query.role || null;
  if (role && !validOperatorRole(role)) return fail(400, 'invalid_operator_directory_query');
  const state = query.state || 'active';
  if (!['active', 'ended', 'revoked', 'all'].includes(state as string)) return fail(400, 'invalid_operator_directory_query');
  const after = query.after || null;
  if (after && !validId(after)) return fail(400, 'invalid_operator_directory_cursor');
  return { q: q ? nameSearch(q) : null, prefix: /^[0-9a-f][0-9a-f-]{3,35}$/i.test(q) ? q.toLowerCase() : null, role, state, after };
}

/** Read existing grants only. This API never confers or changes authority. */
export class OperatorAccessDirectoryStore {
  constructor(private readonly pool: Pool) {}

  async list(personId: string, actor: AuthenticatedSubject, query?: unknown) {
    const db = await this.pool.connect();
    try {
      await db.query('BEGIN');
      await db.query("SET LOCAL statement_timeout = '5000ms'");
      if (!validId(personId) || !actor || actor.client !== 'accesslobby-web' || !actor.sid) return fail(403, 'operator_access_denied');
      await lockOperatorClientAuthentication(db, actor);
      const person = await db.query<{ status: string; session_not_before: string }>(
        'SELECT status,session_not_before FROM persons WHERE id=$1 FOR SHARE', [personId]);
      const p = person.rows[0];
      if (!p || p.status !== 'active') return fail(403, 'operator_access_denied');
      const roles = await db.query(`SELECT role FROM platform_operator_roles WHERE person_id=$1 AND ${currentOperatorRole()} FOR SHARE`, [personId]);
      if (!roles.rowCount) return fail(403, 'operator_access_denied');
      const link = await db.query('SELECT 1 FROM iam_subject_links WHERE person_id=$1 AND issuer=$2 AND subject=$3 FOR SHARE',
        [personId, actor.issuer, actor.subject]);
      if (!link.rowCount) return fail(401, 'session_ended');
      if (!Number.isSafeInteger(actor.expiresAt) || actor.expiresAt! <= Math.floor(Date.now() / 1000) ||
          !isCurrentPersonAuthentication({ sessionNotBefore: Number(p.session_not_before) }, actor)) return fail(401, 'session_ended');
      const revoked = await db.query('SELECT 1 FROM revoked_oidc_sessions WHERE issuer=$1 AND sid=$2 AND expires_at>clock_timestamp() AND ($3::bigint IS NULL OR ended_at>=to_timestamp($3))', [actor.issuer, actor.sid, actor.authTime ?? null]);
      if (revoked.rowCount) return fail(401, 'session_ended');
      const { q, prefix, role, state, after } = parameters(query);
      const result = await db.query<{ id: string; status: 'active' | 'suspended'; grants: Grant[] }>(`SELECT p.id,p.status,
        json_agg(json_build_object('role',r.role,'grantedAt',r.granted_at,'revokedAt',r.revoked_at,'expiresAt',r.expires_at,
          'ended',r.revoked_at IS NULL AND NOT ${currentOperatorRole('r')},
          'grantReference',r.grant_reference,'revokeReference',r.revoke_reference) ORDER BY r.role) AS grants
        FROM persons p JOIN platform_operator_roles r ON r.person_id=p.id LEFT JOIN person_names n ON n.person_id=p.id
        WHERE ($1::text IS NULL OR n.name ILIKE $1 ESCAPE '\\' OR p.id::text LIKE $5 || '%') AND ($2::text IS NULL OR r.role=$2)
          AND ($3='all' OR ($3='active' AND ${currentOperatorRole('r')}) OR ($3='revoked' AND r.revoked_at IS NOT NULL)
            OR ($3='ended' AND r.revoked_at IS NULL AND NOT ${currentOperatorRole('r')}))
          AND ${afterPerson('$4', 'n.name', 'p.id')}
        GROUP BY p.id,p.status,n.name ORDER BY ${nameOrder('n.name', 'p.id')} LIMIT 26`, [q, role, state, after, prefix]);
      const rows = result.rows.slice(0, 25);
      if (actor.expiresAt! <= Math.floor(Date.now() / 1000)) return fail(401, 'session_ended');
      const ended = await db.query('SELECT 1 FROM revoked_oidc_sessions WHERE issuer=$1 AND sid=$2 AND expires_at>clock_timestamp() AND ($3::bigint IS NULL OR ended_at>=to_timestamp($3))', [actor.issuer, actor.sid, actor.authTime ?? null]);
      // The final database reply can arrive after the bearer deadline too.
      if (ended.rowCount || actor.expiresAt! <= Math.floor(Date.now() / 1000)) return fail(401, 'session_ended');
      await db.query('COMMIT');
      return { contract: operatorAccessDirectoryContract, operators: rows.map(row => ({
        personId: row.id, personStatus: row.status, grants: row.grants.map(grant => ({ ...grant,
          effective: row.status === 'active' && grant.revokedAt === null && !grant.ended })),
      })), nextCursor: result.rows.length > 25 ? rows.at(-1)!.id : null };
    } catch (error) { await db.query('ROLLBACK'); throw error; }
    finally { db.release(); }
  }
}
