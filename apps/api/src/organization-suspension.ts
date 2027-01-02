import type { Pool, PoolClient } from 'pg';
import type { AuthenticatedSubject } from './auth.js';
import { currentOperatorAuthentication, lockOperatorClientAuthentication } from './operator-authentication.js';
import { currentOperatorRole } from './operator-role-status.js';
import { OperatorError, validOperatorReference, type OperatorStore } from './operators.js';
import { ownersTimeAfterSuspension } from './organization-owners.js';
import { validId } from './organizations.js';
import { requirePrivilegedStepUp } from './platform-roles.js';

/** ORG-003, ADR 024. An operator suspends an organization that breaks the
 * rules and lifts the suspension again. It is a gate and nothing more:
 * every reader already refuses an organization that is not active, so no
 * membership, access or app is ended, and lifting brings all of it back. */
export const organizationSuspensionContract = 'accesslobby.organization-suspension.v0.1' as const;
export const suspensionReasons = ['terms_broken', 'fraud', 'impersonation', 'security_risk', 'legal_request', 'other'] as const;
export type SuspensionReason = typeof suspensionReasons[number];
/** The organization's owners are told that these two exist only as "suspended": the detail may not be ours to give. */
const withheldReasons: readonly string[] = ['legal_request', 'other'];
export const shownReason = (reason: string | null): string | null => reason === null || withheldReasons.includes(reason) ? null : reason;
/** After a suspension is lifted, an overdue access review waits this long, so that people can still answer it. */
export const reviewGraceDays = 7;

const shownApplications = 25, shownChanges = 10;
const fail = (status: number, code: string): never => { throw new OperatorError(status, code); };
const validVersion = (value: unknown): value is string => typeof value === 'string' &&
  /^(0|[1-9][0-9]{0,18})$/.test(value) && BigInt(value) < 9223372036854775807n;

/** SQL: the app's owner can answer for it. An app of an organization needs that organization to be active too. */
export const ownerActiveSql = (application: string, person: string) => `(${person}.status='active' AND NOT EXISTS (SELECT 1 FROM organizations oo
  WHERE oo.id=${application}.owner_organization_id AND oo.status<>'active'))`;

/** SQL: what operators decided about organization `o`. A freeze for want of a second owner (OWN-006) is not their decision. */
const operatorStatusSql = `CASE WHEN o.owners_frozen_at IS NULL THEN o.status WHEN organization_suspended_by_operator(o.id) THEN 'suspended' ELSE 'active' END`;

interface ChangeRow { version: string; status: 'active' | 'suspended'; reason: SuspensionReason | null; reference: string; changed_by: string; changed_at: Date }
const changeColumns = 'version::text AS version,status,reason,reference,changed_by,changed_at';
const latestChange = async (db: PoolClient, organizationId: string) => (await db.query<ChangeRow>(
  `SELECT ${changeColumns} FROM organization_standing_changes WHERE organization_id=$1 ORDER BY version DESC LIMIT 1`, [organizationId])).rows[0];
const view = (row: ChangeRow) => ({ version: row.version, status: row.status, reason: row.reason, reference: row.reference,
  changedBy: row.changed_by, changedAt: row.changed_at.toISOString() });

interface Decision { status: 'active' | 'suspended'; reason: SuspensionReason | null; reference: string; expectedVersion: string; confirmationName: string | null }
function change(input: unknown): Decision {
  const invalid = () => fail(400, 'invalid_organization_suspension');
  if (!input || typeof input !== 'object' || Array.isArray(input)) return invalid();
  const body = input as Record<string, unknown>, keys = ['status', 'reason', 'reference', 'expectedVersion', 'confirmationName'];
  if (Object.keys(body).length !== keys.length || keys.some(key => !Object.hasOwn(body, key))) return invalid();
  const { status, reason, reference, expectedVersion, confirmationName } = body;
  if (!validOperatorReference(reference) || !validVersion(expectedVersion)) return invalid();
  if (status === 'suspended') {
    if (!(suspensionReasons as readonly unknown[]).includes(reason) || typeof confirmationName !== 'string' || confirmationName.length > 200) return invalid();
    return { status, reason: reason as SuspensionReason, reference, expectedVersion, confirmationName };
  }
  // Lifting needs no reason and no typed name.
  if (status !== 'active' || reason !== null || confirmationName !== null) return invalid();
  return { status, reason: null, reference, expectedVersion, confirmationName: null };
}

export class OrganizationSuspensionStore {
  constructor(private readonly pool: Pool, private readonly operators: OperatorStore) {}

  /** The whole page in one call: the state, what a suspension reaches, and the decisions so far. */
  async detail(actor: string, organizationId: unknown, auth?: AuthenticatedSubject) {
    await this.operators.require(actor, 'read');
    return this.operators.read(actor, async db => {
      if (!validId(organizationId)) return fail(404, 'organization_not_found');
      const row = (await db.query<{ id: string; name: string; status: 'active' | 'suspended'; frozen: boolean; members: number; installations: number; machines: number;
        applications: number; actor_member: boolean; actor_manages: boolean }>(`SELECT o.id,o.name,${operatorStatusSql} AS status,o.owners_frozen_at IS NOT NULL AS frozen,
          (SELECT count(*)::int FROM organization_memberships m JOIN persons p ON p.id=m.person_id AND p.status='active'
            WHERE m.organization_id=o.id AND m.status='active') AS members,
          (SELECT count(*)::int FROM organization_installations i WHERE i.organization_id=o.id AND i.state='confirmed') AS installations,
          (SELECT count(*)::int FROM machine_identities s WHERE s.owner_organization_id=o.id AND s.status='approved' AND s.expires_at>clock_timestamp()) AS machines,
          (SELECT count(*)::int FROM applications a WHERE a.owner_organization_id=o.id AND a.status='active') AS applications,
          EXISTS(SELECT 1 FROM organization_memberships m WHERE m.organization_id=o.id AND m.person_id=$2 AND m.status='active') AS actor_member,
          EXISTS(SELECT 1 FROM platform_operator_roles r WHERE r.person_id=$2 AND r.role='identity_operator' AND ${currentOperatorRole('r')}) AS actor_manages
        FROM organizations o WHERE o.id=$1`, [organizationId, actor])).rows[0];
      if (!row) return fail(404, 'organization_not_found');
      const changes = (await db.query<ChangeRow>(`SELECT ${changeColumns} FROM organization_standing_changes
        WHERE organization_id=$1 ORDER BY version DESC LIMIT $2`, [organizationId, shownChanges])).rows;
      const applications = (await db.query<{ id: string; name: string }>(`SELECT id,name FROM applications
        WHERE owner_organization_id=$1 AND status='active' ORDER BY name,id LIMIT $2`, [organizationId, shownApplications])).rows;
      const conflict = row.status === 'suspended' && row.actor_member && changes[0]?.changed_by !== actor.toLowerCase();
      return { contract: organizationSuspensionContract,
        organization: { id: row.id, name: row.name, status: row.status, version: changes[0]?.version ?? '0', frozen: row.frozen },
        reach: { members: row.members, installations: row.installations, services: row.machines, applications: row.applications },
        activeApplications: applications, changes: changes.map(view),
        permission: !row.actor_manages ? 'role_required' as const : conflict ? 'own_organization' as const : 'allowed' as const };
    }, auth);
  }

  async change(actor: string, organizationId: unknown, input: unknown, auth?: AuthenticatedSubject) {
    requirePrivilegedStepUp(auth);
    if (!validId(actor)) return fail(403, 'operator_access_denied');
    if (!validId(organizationId)) return fail(404, 'organization_not_found');
    const wanted = change(input), me = actor.toLowerCase();
    const db = await this.pool.connect();
    try {
      await db.query('BEGIN');
      await db.query("SET LOCAL statement_timeout='5000ms'");
      // Calling client, organization, then person: the order other organization writers use.
      await lockOperatorClientAuthentication(db, auth);
      const organization = (await db.query<{ id: string; name: string; status: 'active' | 'suspended' }>(`SELECT o.id,o.name,${operatorStatusSql} AS status FROM organizations o WHERE o.id=$1 FOR UPDATE`, [organizationId])).rows[0];
      const person = (await db.query<{ status: string }>('SELECT status FROM persons WHERE id=$1 FOR SHARE', [actor])).rows[0];
      const grant = await db.query(`SELECT 1 FROM platform_operator_roles WHERE person_id=$1 AND role='identity_operator' AND ${currentOperatorRole()} FOR SHARE`, [actor]);
      if (person?.status !== 'active' || !grant.rowCount) return fail(403, 'operator_access_denied');
      await currentOperatorAuthentication(db, actor, auth);
      if (!organization) return fail(404, 'organization_not_found');
      const latest = await latestChange(db, organization.id), version = latest?.version ?? '0';
      // A repeat of the request that made the current decision answers like the first one did.
      const retry = latest !== undefined && latest.changed_by === me && latest.status === wanted.status && latest.reason === wanted.reason &&
        latest.reference === wanted.reference && BigInt(version) === BigInt(wanted.expectedVersion) + 1n;
      if (version !== wanted.expectedVersion && !retry) return fail(409, 'stale_organization_suspension');
      const changed = !retry && organization.status !== wanted.status;
      if (changed) {
        if (wanted.status === 'suspended' && wanted.confirmationName!.trim() !== organization.name.trim()) return fail(409, 'organization_name_mismatch');
        // Nobody frees their own organization from a decision somebody else made.
        if (wanted.status === 'active' && latest?.changed_by !== me && (await db.query(`SELECT 1 FROM organization_memberships
          WHERE organization_id=$1 AND person_id=$2 AND status='active'`, [organization.id, actor])).rowCount) return fail(403, 'own_organization_suspension');
        await recordStanding(db, { organizationId: organization.id, version: (BigInt(version) + 1n).toString(), status: wanted.status,
          reason: wanted.reason, reference: wanted.reference, changedBy: actor });
      }
      const current = await latestChange(db, organization.id);
      await currentOperatorAuthentication(db, actor, auth);
      await db.query('COMMIT');
      return { contract: organizationSuspensionContract, changed,
        organization: { id: organization.id, status: changed ? wanted.status : organization.status, version: current?.version ?? '0' } };
    } catch (error) { await db.query('ROLLBACK').catch(() => {}); throw error; }
    finally { db.release(); }
  }
}

/** One decision, in the caller's transaction and with the organization locked: the record, the state and the operator history. */
export async function recordStanding(db: PoolClient, decision: { organizationId: string; version: string; status: 'active' | 'suspended';
  reason: string | null; reference: string; changedBy: string }) {
  await db.query(`INSERT INTO organization_standing_changes(organization_id,version,status,reason,reference,changed_by) VALUES($1,$2,$3,$4,$5,$6)`,
    [decision.organizationId, decision.version, decision.status, decision.reason, decision.reference, decision.changedBy]);
  // A freeze (OWN-006) outlives the operator's suspension.
  await db.query("UPDATE organizations SET status=CASE WHEN owners_frozen_at IS NULL THEN $2 ELSE 'suspended' END WHERE id=$1", [decision.organizationId, decision.status]);
  if (decision.status === 'active') await ownersTimeAfterSuspension(db, decision.organizationId);
  await db.query(`INSERT INTO operator_audit_events(actor_person_id,action,target_type,target_id,reference) VALUES($1,$2,'organization',$3,$4)`,
    [decision.changedBy, decision.status === 'suspended' ? 'operator.organization.suspended' : 'operator.organization.reinstated',
      decision.organizationId, decision.reference]);
}
