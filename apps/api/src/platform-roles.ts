import type { Pool, PoolClient } from 'pg';
import type { AuthenticatedSubject } from './auth.js';
import { currentOperatorAuthentication, lockOperatorClientAuthentication } from './operator-authentication.js';
import { governanceRoles, OperatorError, operatorContract, validOperatorReference, validOperatorRole,
  type OperatorRole } from './operators.js';
import { validId } from './organizations.js';

const fail = (status: number, code: string): never => { throw new OperatorError(status, code); };
export type RoleOperation = 'grant' | 'revoke';

/** Console role changes need fresh native second-factor assurance even where
 * the general operator MFA policy is still off (ADR 030). Internal callers
 * (protected CLI, tests) pass no browser subject and are not affected. */
export function requirePrivilegedStepUp(auth: AuthenticatedSubject | undefined) {
  if (auth !== undefined && auth?.acr !== '2') fail(403, 'operator_step_up_required');
}

/** Grant or revoke one role. Callers have already locked the target person row.
 * Refuses to remove the last current platform owner. Writes one audit event
 * only when something changed. `actor` is null for the protected CLI. */
export async function writeRoleChange(db: PoolClient, personId: string, operation: RoleOperation, role: OperatorRole,
  reference: string, actor: string | null) {
  if (operation === 'revoke' && role === 'platform_owner') {
    // Lock every current owner grant so two concurrent revocations serialize.
    const owners = await db.query<{ person_id: string; status: string }>(`SELECT r.person_id,p.status
      FROM platform_operator_roles r JOIN persons p ON p.id=r.person_id
      WHERE r.role='platform_owner' AND r.revoked_at IS NULL ORDER BY r.person_id FOR UPDATE OF r`);
    const remaining = owners.rows.filter(row => row.person_id !== personId.toLowerCase() && row.status === 'active');
    if (owners.rows.some(row => row.person_id === personId.toLowerCase()) && remaining.length === 0) {
      fail(409, 'last_platform_owner');
    }
  }
  const change = operation === 'grant'
    ? await db.query(`INSERT INTO platform_operator_roles (person_id, role, grant_reference)
        VALUES ($1, $2, $3) ON CONFLICT (person_id, role) DO UPDATE SET granted_at = now(),
        grant_reference = EXCLUDED.grant_reference, revoked_at = NULL, revoke_reference = NULL
        , grant_version = platform_operator_roles.grant_version + 1
        WHERE platform_operator_roles.revoked_at IS NOT NULL RETURNING person_id`, [personId, role, reference])
    : await db.query(`UPDATE platform_operator_roles SET revoked_at = now(), revoke_reference = $3
        WHERE person_id = $1 AND role = $2 AND revoked_at IS NULL RETURNING person_id`, [personId, role, reference]);
  const changed = change.rowCount === 1;
  if (changed) {
    await db.query(`INSERT INTO operator_audit_events (actor_person_id, action, target_type, target_id, reference)
      VALUES ($1, $2, 'person', $3, $4)`, [actor, `operator.role.${role}.${operation === 'grant' ? 'granted' : 'revoked'}`,
      personId, reference]);
  }
  return changed;
}

function parseChange(input: unknown) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return fail(400, 'invalid_role_change');
  const body = input as Record<string, unknown>;
  if (Object.keys(body).length !== 3 || Object.keys(body).some(key => !['operation', 'role', 'reference'].includes(key)) ||
      (body.operation !== 'grant' && body.operation !== 'revoke') || !validOperatorRole(body.role) ||
      !validOperatorReference(body.reference)) return fail(400, 'invalid_role_change');
  return { operation: body.operation as RoleOperation, role: body.role, reference: body.reference };
}

/** Operator console role management (ADR 030). Governance roles only manage
 * grants; they never imply directory, review, people or activation powers. */
export class PlatformRoleStore {
  constructor(private readonly pool: Pool) {}

  async change(actor: string, target: string, input: unknown, auth?: AuthenticatedSubject) {
    requirePrivilegedStepUp(auth);
    if (!validId(actor)) return fail(403, 'operator_access_denied');
    if (!validId(target)) return fail(404, 'person_not_found');
    const { operation, role, reference } = parseChange(input);
    if (target.toLowerCase() === actor.toLowerCase()) return fail(403, 'self_role_change_forbidden');
    const db = await this.pool.connect();
    try {
      await db.query('BEGIN');
      await db.query("SET LOCAL statement_timeout = '5000ms'");
      await lockOperatorClientAuthentication(db, auth);
      // Same person-first lock order as person status changes and the CLI.
      const people = await db.query<{ id: string; status: string }>(
        'SELECT id,status FROM persons WHERE id=ANY($1::uuid[]) ORDER BY id FOR UPDATE', [[actor, target]]);
      const actorRow = people.rows.find(row => row.id === actor.toLowerCase());
      const targetRow = people.rows.find(row => row.id === target.toLowerCase());
      if (actorRow?.status !== 'active') return fail(403, 'operator_access_denied');
      const actorRoles = (await db.query<{ role: OperatorRole }>(`SELECT role FROM platform_operator_roles
        WHERE person_id=$1 AND revoked_at IS NULL AND role=ANY($2::text[]) ORDER BY role FOR SHARE`,
      [actor, governanceRoles])).rows.map(row => row.role);
      if (!actorRoles.length) return fail(403, 'operator_access_denied');
      await currentOperatorAuthentication(db, actor, auth);
      if (!targetRow) return fail(404, 'person_not_found');
      const owner = actorRoles.includes('platform_owner');
      if (governanceRoles.includes(role) && !owner) return fail(403, 'platform_owner_required');
      // An administrator cannot strip or change another governance holder.
      const targetGovernance = await db.query(`SELECT 1 FROM platform_operator_roles
        WHERE person_id=$1 AND revoked_at IS NULL AND role=ANY($2::text[]) FOR SHARE`, [target, governanceRoles]);
      if (targetGovernance.rowCount && !owner) return fail(403, 'platform_owner_required');
      if (operation === 'grant' && targetRow.status !== 'active') return fail(409, 'active_operator_person_required');
      const changed = await writeRoleChange(db, target, operation, role, reference, actor.toLowerCase());
      await currentOperatorAuthentication(db, actor, auth);
      await db.query('COMMIT');
      return { contract: operatorContract, personId: target.toLowerCase(), role, operation, changed };
    } catch (error) { await db.query('ROLLBACK'); throw error; }
    finally { db.release(); }
  }
}
