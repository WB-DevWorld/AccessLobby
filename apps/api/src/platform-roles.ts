import { createHash } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { AuthenticatedSubject } from './auth.js';
import { currentOperatorAuthentication, lockOperatorClientAuthentication } from './operator-authentication.js';
import { currentOperatorRole } from './operator-role-status.js';
import { governanceRoles, OperatorError, operatorContract, OperatorStore, validOperatorReference, validOperatorRole,
  type OperatorRole } from './operators.js';
import { validId } from './organizations.js';
import { secondPerson, secondPersonViews, type HighRiskAction } from './second-person.js';

const fail = (status: number, code: string): never => { throw new OperatorError(status, code); };
export const personRolesContract = 'accesslobby.person-roles.v0.1' as const;
export type RoleOperation = 'grant' | 'revoke';

/** Console role changes need fresh native second-factor assurance even where
 * the general operator MFA policy is still off (ADR 031). Internal callers
 * (protected CLI, tests) pass no browser subject and are not affected. */
export function requirePrivilegedStepUp(auth: AuthenticatedSubject | undefined) {
  if (auth !== undefined && auth?.acr !== '2') fail(403, 'operator_step_up_required');
}

/** The longest a role can be given for; after that someone decides again. */
export const longestRoleDays = 366;
const dayMs = 86_400_000;

/** ROL-001. The last day the role works, as a UTC date, becomes the instant it
 * ends: midnight after that day. The owner role never ends by itself. */
export function roleEnd(operation: unknown, role: unknown, lastDay: unknown, now = Date.now()): Date | null {
  if (lastDay === null || lastDay === undefined) return null;
  if (operation !== 'grant' || typeof lastDay !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(lastDay)) return fail(400, 'invalid_role_end');
  const start = Date.parse(`${lastDay}T00:00:00.000Z`);
  if (!Number.isFinite(start) || new Date(start).toISOString().slice(0, 10) !== lastDay) return fail(400, 'invalid_role_end');
  if (role === 'platform_owner') return fail(409, 'owner_role_cannot_end');
  const end = start + dayMs;
  if (end <= now || start > now + longestRoleDays * dayMs) return fail(400, 'invalid_role_end');
  return new Date(end);
}

/** Grant or revoke one role, or change when a held role ends. Callers have
 * already locked the target person row. Refuses to remove the last current
 * platform owner. Writes audit events only when something changed. `actor` is
 * null for the protected CLI. A grant states the whole wanted result, so a
 * grant without an end removes one. */
export async function writeRoleChange(db: PoolClient, personId: string, operation: RoleOperation, role: OperatorRole,
  reference: string, actor: string | null, expiresAt: Date | null = null) {
  if (operation === 'revoke' && role === 'platform_owner') {
    // Lock every current owner grant so two concurrent revocations serialize.
    const owners = await db.query<{ person_id: string; status: string }>(`SELECT r.person_id,p.status
      FROM platform_operator_roles r JOIN persons p ON p.id=r.person_id
      WHERE r.role='platform_owner' AND ${currentOperatorRole('r')} ORDER BY r.person_id FOR UPDATE OF r`);
    const remaining = owners.rows.filter(row => row.person_id !== personId.toLowerCase() && row.status === 'active');
    if (owners.rows.some(row => row.person_id === personId.toLowerCase()) && remaining.length === 0) {
      fail(409, 'last_platform_owner');
    }
  }
  const audit = (event: string) => db.query(`INSERT INTO operator_audit_events (actor_person_id, action, target_type, target_id, reference)
    VALUES ($1, $2, 'person', $3, $4)`, [actor, `operator.role.${role}.${event}`, personId, reference]);
  // History names the last day itself, because a later change replaces the stored end.
  const auditEnd = (end: Date) => audit(`ends_after_${new Date(end.getTime() - 1).toISOString().slice(0, 10).replaceAll('-', '_')}`);
  if (operation === 'revoke') {
    const revoked = await db.query(`UPDATE platform_operator_roles SET revoked_at = now(), revoke_reference = $3
      WHERE person_id = $1 AND role = $2 AND ${currentOperatorRole()} RETURNING person_id`, [personId, role, reference]);
    if (revoked.rowCount) await audit('revoked');
    return revoked.rowCount === 1;
  }
  // A role that was revoked or has ended starts again as a new grant: earlier
  // approvals tied to the old grant version stay ended.
  const granted = await db.query(`INSERT INTO platform_operator_roles (person_id, role, grant_reference, expires_at)
    VALUES ($1, $2, $3, $4) ON CONFLICT (person_id, role) DO UPDATE SET granted_at = now(),
    grant_reference = EXCLUDED.grant_reference, revoked_at = NULL, revoke_reference = NULL,
    expires_at = EXCLUDED.expires_at, grant_version = platform_operator_roles.grant_version + 1
    WHERE NOT ${currentOperatorRole('platform_operator_roles')} RETURNING person_id`, [personId, role, reference, expiresAt]);
  if (granted.rowCount) {
    await audit('granted');
    if (expiresAt) await auditEnd(expiresAt);
    return true;
  }
  const moved = await db.query(`UPDATE platform_operator_roles SET expires_at = $3
    WHERE person_id = $1 AND role = $2 AND expires_at IS DISTINCT FROM $3::timestamptz RETURNING person_id`, [personId, role, expiresAt]);
  if (moved.rowCount) await (expiresAt ? auditEnd(expiresAt) : audit('end_removed'));
  return moved.rowCount === 1;
}

interface RoleChange { operation: RoleOperation; role: OperatorRole; lastDay: string | null; expiresAt: Date | null }
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

function parseChange(input: unknown): RoleChange & { reference: string; expectedState: string | null } {
  if (!record(input)) return fail(400, 'invalid_role_change');
  const required = ['operation', 'role', 'reference'], optional = ['lastDay', 'expectedState'];
  if (required.some(key => !Object.hasOwn(input, key)) || Object.keys(input).some(key => !required.includes(key) && !optional.includes(key)) ||
      !validOperatorReference(input.reference) ||
      (input.expectedState !== undefined && (typeof input.expectedState !== 'string' || !/^[0-9a-f]{64}$/.test(input.expectedState)))) {
    return fail(400, 'invalid_role_change');
  }
  return { ...parseWanted(input), reference: input.reference, expectedState: (input.expectedState as string | undefined) ?? null };
}
function parseWanted(input: Record<string, unknown>): RoleChange {
  if ((input.operation !== 'grant' && input.operation !== 'revoke') || !validOperatorRole(input.role)) return fail(400, 'invalid_role_change');
  const lastDay = input.lastDay === undefined || input.lastDay === null || input.lastDay === '' ? null : input.lastDay;
  const expiresAt = roleEnd(input.operation, input.role, lastDay);
  return { operation: input.operation, role: input.role, lastDay: lastDay as string | null, expiresAt };
}

interface HeldRole { role: OperatorRole; granted_at: Date; expires_at: Date | null; revoked_at: Date | null; grant_reference: string;
  grant_version: string; current: boolean }
interface Situation { actorRoles: OperatorRole[]; target: { id: string; status: string; status_version: string } | undefined; held: HeldRole[]; otherHolders: number }

/** Why this change would be refused, in the order the change itself checks. */
function refusal(actor: string, target: string, change: RoleChange, now: Situation): [number, string] | null {
  if (target.toLowerCase() === actor.toLowerCase()) return [403, 'self_role_change_forbidden'];
  if (!now.target) return [404, 'person_not_found'];
  const owner = now.actorRoles.includes('platform_owner');
  if (governanceRoles.includes(change.role) && !owner) return [403, 'platform_owner_required'];
  // An administrator cannot strip or change another governance holder.
  if (!owner && now.held.some(row => row.current && governanceRoles.includes(row.role))) return [403, 'platform_owner_required'];
  if (change.operation === 'grant' && now.target.status !== 'active') return [409, 'active_operator_person_required'];
  if (change.operation === 'revoke' && change.role === 'platform_owner' && now.otherHolders === 0 &&
      now.held.some(row => row.current && row.role === 'platform_owner')) return [409, 'last_platform_owner'];
  return null;
}

/** Binds a confirmed change to exactly what its preview showed. */
const stateOf = (target: string, change: RoleChange, now: Situation) => createHash('sha256').update(JSON.stringify([
  'accesslobby.role-preview.v1', target.toLowerCase(), change.operation, change.role, change.lastDay, now.target?.status, now.target?.status_version,
  now.held.map(row => [row.role, row.grant_version, row.current, row.expires_at?.toISOString() ?? null])])).digest('hex');

const effectOf = (change: RoleChange, held: HeldRole | undefined) =>
  change.operation === 'revoke' ? held ? 'revoke' as const : 'none' as const
    : !held ? 'grant' as const : (held.expires_at?.getTime() ?? null) === (change.expiresAt?.getTime() ?? null) ? 'none' as const : 'change_end' as const;

/** ROL-002. Changes that could hand over AccessLobby itself: giving, or
 * giving for longer, a role that manages roles or people, and removing an
 * owner. Taking any other role away stays immediate, for emergencies. */
function highRisk(target: string, change: RoleChange, now: Situation): HighRiskAction | null {
  const held = now.held.find(row => row.current && row.role === change.role), effect = effectOf(change, held);
  const longer = effect === 'change_end' && (!change.expiresAt || (held!.expires_at !== null && change.expiresAt > held!.expires_at));
  const risky = effect === 'revoke' ? change.role === 'platform_owner'
    : (effect === 'grant' || longer) && ['platform_admin', 'platform_owner', 'identity_operator'].includes(change.role);
  if (!risky) return null;
  const ownerOnly = governanceRoles.includes(change.role) || now.held.some(row => row.current && governanceRoles.includes(row.role));
  return { kind: 'role_change', key: `role:${target.toLowerCase()}:${change.role}`, exact: [stateOf(target, change, now)], subject: target.toLowerCase(),
    details: { personId: target.toLowerCase(), operation: change.operation, role: change.role, lastDay: change.lastDay },
    roles: ownerOnly ? ['platform_owner'] : governanceRoles };
}

async function readSituation(db: PoolClient, actor: string, target: string, role: OperatorRole | null, lock: '' | 'FOR SHARE'): Promise<Situation> {
  const actorRoles = (await db.query<{ role: OperatorRole }>(`SELECT role FROM platform_operator_roles
    WHERE person_id=$1 AND ${currentOperatorRole()} AND role=ANY($2::text[]) ORDER BY role ${lock}`, [actor, governanceRoles])).rows.map(row => row.role);
  const person = (await db.query<{ id: string; status: string; status_version: string }>('SELECT id,status,status_version FROM persons WHERE id=$1', [target])).rows[0];
  const held = (await db.query<HeldRole>(`SELECT role,granted_at,expires_at,revoked_at,grant_reference,grant_version,${currentOperatorRole()} AS current
    FROM platform_operator_roles WHERE person_id=$1 ORDER BY role ${lock}`, [target])).rows;
  const otherHolders = role ? (await db.query<{ count: number }>(`SELECT count(*)::int AS count FROM platform_operator_roles r JOIN persons p ON p.id=r.person_id
    WHERE r.role=$1 AND r.person_id<>$2 AND p.status='active' AND ${currentOperatorRole('r')}`, [role, target])).rows[0]!.count : 0;
  return { actorRoles, target: person, held, otherHolders };
}

/** Operator console role management (ADR 031, ROL-001). Governance roles only
 * manage grants; they never imply directory, review, people or activation powers. */
export class PlatformRoleStore {
  constructor(private readonly pool: Pool, private readonly operators = new OperatorStore(pool)) {}

  /** One person's current roles and, when a change is described, exactly what
   * it would do. Reads only. */
  async detail(actor: string, target: string, query: unknown, auth?: AuthenticatedSubject) {
    await this.operators.require(actor, 'roles');
    if (!validId(target)) return fail(404, 'person_not_found');
    const input = query === undefined ? {} : query;
    if (!record(input) || Object.keys(input).some(key => !['operation', 'role', 'lastDay'].includes(key)) ||
        Object.values(input).some(value => typeof value !== 'string')) return fail(400, 'invalid_role_change');
    const change = Object.keys(input).length ? parseWanted(input) : null;
    return this.operators.read(actor, async db => {
      const now = await readSituation(db, actor, target, change?.role ?? null, '');
      if (!now.actorRoles.length) return fail(403, 'operator_access_denied');
      if (!now.target) return fail(404, 'person_not_found');
      const refused = change && refusal(actor, target, change, now);
      const held = change ? now.held.find(row => row.current && row.role === change.role) : undefined;
      const risky = change && !refused ? highRisk(target, change, now) : null;
      return { contract: personRolesContract, personId: now.target.id, personStatus: now.target.status,
        self: now.target.id === actor.toLowerCase(),
        roles: now.held.filter(row => row.current).map(row => ({ role: row.role, grantedAt: row.granted_at.toISOString(),
          expiresAt: row.expires_at?.toISOString() ?? null, grantReference: row.grant_reference })),
        preview: change ? { operation: change.operation, role: change.role, lastDay: change.lastDay, effect: effectOf(change, held),
          expiresAt: change.expiresAt?.toISOString() ?? null, otherHolders: now.otherHolders, refusal: refused?.[1] ?? null,
          state: stateOf(target, change, now), secondPerson: risky ? (await secondPersonViews(db, [risky], actor)).get(risky.key) ?? null : null } : null };
    }, auth);
  }

  async change(actor: string, target: string, input: unknown, auth?: AuthenticatedSubject) {
    requirePrivilegedStepUp(auth);
    if (!validId(actor)) return fail(403, 'operator_access_denied');
    if (!validId(target)) return fail(404, 'person_not_found');
    const change = parseChange(input), { operation, role } = change;
    if (target.toLowerCase() === actor.toLowerCase()) return fail(403, 'self_role_change_forbidden');
    // The console always previews a grant first; taking a role away can never be held up by it.
    if (auth !== undefined && operation === 'grant' && !change.expectedState) return fail(400, 'role_preview_required');
    const db = await this.pool.connect();
    try {
      await db.query('BEGIN');
      await db.query("SET LOCAL statement_timeout = '5000ms'");
      await lockOperatorClientAuthentication(db, auth);
      // Same person-first lock order as person status changes and the CLI.
      const people = await db.query<{ id: string; status: string }>(
        'SELECT id,status FROM persons WHERE id=ANY($1::uuid[]) ORDER BY id FOR UPDATE', [[actor, target]]);
      if (people.rows.find(row => row.id === actor.toLowerCase())?.status !== 'active') return fail(403, 'operator_access_denied');
      const now = await readSituation(db, actor, target, role, 'FOR SHARE');
      if (!now.actorRoles.length) return fail(403, 'operator_access_denied');
      await currentOperatorAuthentication(db, actor, auth);
      const refused = refusal(actor, target, change, now);
      if (refused) return fail(...refused);
      if (change.expectedState && change.expectedState !== stateOf(target, change, now)) return fail(409, 'stale_role_change');
      const effect = effectOf(change, now.held.find(row => row.current && row.role === role));
      const risky = highRisk(target, change, now), second = risky && await secondPerson(db, risky, actor, change.reference);
      if (second && !second.go) {
        await currentOperatorAuthentication(db, actor, auth);
        await db.query('COMMIT');
        return { contract: operatorContract, personId: target.toLowerCase(), role, operation, effect: 'waiting' as const, changed: false, waiting: second.waiting };
      }
      const changed = await writeRoleChange(db, target, operation, role, change.reference, actor.toLowerCase(), change.expiresAt);
      await currentOperatorAuthentication(db, actor, auth);
      await db.query('COMMIT');
      return { contract: operatorContract, personId: target.toLowerCase(), role, operation, effect, changed };
    } catch (error) { await db.query('ROLLBACK'); throw error; }
    finally { db.release(); }
  }
}
