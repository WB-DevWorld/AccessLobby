import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { AuthenticatedSubject } from './auth.js';
import { limitToOrganization } from './company-scope.js';
import { ApplicationError, currentGrantOwnerAuthentication, lockApplicationOwnerClientAuthentication } from './applications.js';
import { lockApplicationManager } from './application-managers.js';
import { validId } from './organizations.js';

/** ASSIGN-001 (audit EX09). Inside a confirmed installation, the customer
 * organization's owners and administrators give a person's current
 * membership period reasons to use one capability: directly, or through a
 * local group the period belongs to. Each reason has its own expiry and end,
 * so ending one never ends another. Validity is worked out afresh each time
 * (effectiveReasons); nothing is cached as a grant. Lock order: calling
 * client, installation, organization, membership, group, period, stream. */
export const organizationAssignmentsContract = 'accesslobby.organization-assignments.v0.1' as const;
export const capabilities = ['finance', 'sales.read', 'project.read', 'studio.read', 'studio.write', 'studio.publish'] as const;
export type Capability = typeof capabilities[number];
const maxReasonLifetimeMs = 400 * 24 * 60 * 60 * 1000;
const fail = (status: number, code: string): never => { throw new ApplicationError(status, code); };
const revisionPattern = /^(0|[1-9][0-9]{0,18})$/;
const object = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
const exactKeys = (body: Record<string, unknown>, required: string[], optional: string[] = []) =>
  required.every(key => key in body) && Object.keys(body).every(key => required.includes(key) || optional.includes(key));
const revision = (value: unknown): value is string => typeof value === 'string' && revisionPattern.test(value);
export const isCapability = (value: unknown): value is Capability => typeof value === 'string' && (capabilities as readonly string[]).includes(value);

function groupInput(value: unknown) {
  const body = object(value);
  if (!body || !exactKeys(body, ['label', 'expectedInstallationRevision']) || typeof body.label !== 'string' ||
      body.label.trim().length < 2 || body.label.trim().length > 70 || /[\u0000-\u001f\u007f]/.test(body.label) ||
      !revision(body.expectedInstallationRevision)) return fail(400, 'invalid_group');
  return { label: body.label.trim(), expected: body.expectedInstallationRevision };
}
function memberInput(value: unknown) {
  const body = object(value);
  if (!body || !exactKeys(body, ['termId', 'expectedGroupRevision', 'operation']) || !validId(body.termId) ||
      !revision(body.expectedGroupRevision) || (body.operation !== 'add' && body.operation !== 'remove')) return fail(400, 'invalid_group_member');
  return { termId: (body.termId as string).toLowerCase(), expected: body.expectedGroupRevision, operation: body.operation };
}
function reasonInput(value: unknown, now: number) {
  const body = object(value), source = object(body?.source);
  if (!body || !source || !exactKeys(body, ['termId', 'capability', 'expectedAuthorityRevision', 'expiresAt', 'source']) ||
      !validId(body.termId) || !isCapability(body.capability) || !revision(body.expectedAuthorityRevision)) return fail(400, 'invalid_assignment');
  const expiresAt = typeof body.expiresAt === 'string' && /Z$/.test(body.expiresAt) ? Date.parse(body.expiresAt) : NaN;
  if (!Number.isFinite(expiresAt) || expiresAt <= now || expiresAt > now + maxReasonLifetimeMs) return fail(400, 'invalid_assignment');
  let groupId: string | null = null;
  if (source.kind === 'group' && exactKeys(source, ['kind', 'groupId']) && validId(source.groupId)) groupId = (source.groupId as string).toLowerCase();
  else if (!(source.kind === 'direct' && exactKeys(source, ['kind']))) return fail(400, 'invalid_assignment');
  return { termId: (body.termId as string).toLowerCase(), capability: body.capability, expected: body.expectedAuthorityRevision,
    expiresAt: new Date(expiresAt), groupId };
}
function endInput(value: unknown) {
  const body = object(value);
  if (!body || !exactKeys(body, ['expectedAuthorityRevision']) || !revision(body.expectedAuthorityRevision)) return fail(400, 'invalid_assignment');
  return body.expectedAuthorityRevision;
}

export type EffectiveReason = { id: string; sourceKind: 'direct' | 'group' | 'delegated'; groupId: string | null; expiresAt: Date };

/** Direct and group reasons that hold right now for a term and capability:
 * open, started, not yet expired, inside a confirmed installation, an open
 * period of an active membership in an active organization, and, for a group
 * reason, an open group stay. A guest or supplier whose end date has passed
 * has none (GUEST-001). Reads only; callers lock what they rely on. */
export async function ownReasons(db: PoolClient, installationId: string, termId: string, capability: Capability): Promise<EffectiveReason[]> {
  return (await db.query<{ id: string; source_kind: 'direct' | 'group'; group_id: string | null; expires_at: Date }>(
    `SELECT a.id,a.source_kind,gm.group_id,a.expires_at FROM organization_assignments a
      JOIN organization_installations i ON i.id=a.installation_id AND i.state='confirmed'
      JOIN organizations o ON o.id=a.organization_id AND o.status='active'
      JOIN organization_membership_periods p ON p.id=a.term_id AND p.ended_at IS NULL
      JOIN organization_memberships m ON m.organization_id=p.organization_id AND m.person_id=p.person_id AND m.status='active'
      LEFT JOIN assignment_group_members gm ON gm.id=a.group_member_id
      WHERE a.installation_id=$1 AND a.term_id=$2 AND a.capability=$3 AND a.ended_at IS NULL
        AND a.starts_at<=clock_timestamp() AND a.expires_at>clock_timestamp()
        AND (a.source_kind='direct' OR (gm.id IS NOT NULL AND gm.ended_at IS NULL))
        AND NOT EXISTS (SELECT 1 FROM organization_external_participants x
          WHERE x.term_id=a.term_id AND x.ended_at IS NULL AND x.ends_at<=clock_timestamp())
      ORDER BY a.expires_at,a.id`, [installationId, termId, capability])).rows
    .map(row => ({ id: row.id, sourceKind: row.source_kind, groupId: row.group_id, expiresAt: row.expires_at }));
}

/** Every reason that holds right now: the term's own, plus delegations
 * (DLG-001) that have started and not ended, to a delegate who is not a guest
 * past their date, from a giver who holds the capability through a reason of
 * their own at this moment. Delegated reasons are never passed on. */
export async function effectiveReasons(db: PoolClient, installationId: string, termId: string, capability: Capability): Promise<EffectiveReason[]> {
  const own = await ownReasons(db, installationId, termId, capability);
  const delegations = (await db.query<{ id: string; delegator_term_id: string; ends_at: Date }>(
    `SELECT d.id,d.delegator_term_id,d.ends_at FROM organization_delegations d
      JOIN organization_membership_periods p ON p.id=d.delegate_term_id AND p.ended_at IS NULL
      JOIN organization_memberships m ON m.organization_id=p.organization_id AND m.person_id=p.person_id AND m.status='active'
      WHERE d.installation_id=$1 AND d.delegate_term_id=$2 AND d.capability=$3 AND d.ended_at IS NULL
        AND d.starts_at<=clock_timestamp() AND d.ends_at>clock_timestamp()
        AND NOT EXISTS (SELECT 1 FROM organization_external_participants x
          WHERE x.term_id=d.delegate_term_id AND x.ended_at IS NULL AND x.ends_at<=clock_timestamp())
      ORDER BY d.ends_at,d.id LIMIT 10`, [installationId, termId, capability])).rows;
  const delegated: EffectiveReason[] = [];
  for (const delegation of delegations) {
    const giver = await ownReasons(db, installationId, delegation.delegator_term_id, capability);
    if (!giver.length) continue;
    const latest = Math.max(...giver.map(reason => reason.expiresAt.getTime()));
    delegated.push({ id: delegation.id, sourceKind: 'delegated', groupId: null,
      expiresAt: new Date(Math.min(latest, delegation.ends_at.getTime())) });
  }
  return [...own, ...delegated];
}

export class OrganizationAssignmentStore {
  constructor(private readonly pool: Pool) {}

  protected async transaction<T>(actor: string, auth: AuthenticatedSubject | undefined, work: (db: PoolClient) => Promise<T>): Promise<T> {
    if (!validId(actor)) return fail(401, 'session_ended');
    const db = await this.pool.connect();
    try {
      await db.query('BEGIN');
      await db.query("SET LOCAL statement_timeout='5000ms'");
      await lockApplicationOwnerClientAuthentication(db, auth);
      const result = await work(db);
      const person = (await db.query<{ status: string; session_not_before: string }>(
        'SELECT status,session_not_before FROM persons WHERE id=$1 FOR SHARE', [actor])).rows[0];
      if (!person) return fail(403, 'application_owner_unavailable');
      await currentGrantOwnerAuthentication(db, actor, person, auth);
      await db.query('COMMIT');
      return result;
    } catch (error) { await db.query('ROLLBACK'); throw error; }
    finally { db.release(); }
  }

  /** A confirmed installation that the actor administers as the customer. Others learn nothing. */
  protected async installation(db: PoolClient, installationId: string, actor: string, lock: 'SHARE' | 'UPDATE' = 'SHARE') {
    if (!validId(installationId)) return fail(404, 'installation_not_found');
    const row = (await db.query<{ id: string; organization_id: string; state: string; revision: string }>(
      `SELECT id,organization_id,state,revision::text AS revision FROM organization_installations WHERE id=$1 FOR ${lock}`, [installationId])).rows[0];
    if (!row || row.state !== 'confirmed') return fail(404, 'installation_not_found');
    if (!await lockApplicationManager(db, { owner_person_id: '', owner_organization_id: row.organization_id }, actor)) return fail(404, 'installation_not_found');
    // SEC-010: from here to the end of the transaction the database shows only this organization.
    await limitToOrganization(db, row.organization_id);
    return row;
  }

  protected async streamRevision(db: PoolClient, installationId: string) {
    // Locks the installation's stream so the expected revision holds until commit.
    const row = (await db.query<{ revision: string }>(`SELECT revision::text AS revision FROM authority_streams
      WHERE scope_kind='installation' AND scope_id=$1 FOR UPDATE`, [installationId])).rows[0];
    return row?.revision ?? '0';
  }

  protected async openTerm(db: PoolClient, organizationId: string, termId: string) {
    const term = (await db.query<{ person_id: string }>(`SELECT person_id FROM organization_membership_periods
      WHERE id=$1 AND organization_id=$2 AND ended_at IS NULL FOR SHARE`, [termId, organizationId])).rows[0];
    if (!term) return fail(409, 'term_not_current');
    return term;
  }

  /** A branch's, department's or team's own group (UNIT-002) holds exactly the
   * unit's people, so nobody is added, removed or given more through it by hand. */
  protected async notUnitGroup(db: PoolClient, groupId: string) {
    if ((await db.query('SELECT 1 FROM organization_unit_app_rules WHERE group_id=$1 LIMIT 1', [groupId])).rowCount) return fail(409, 'group_follows_unit');
  }

  async createGroup(actor: string, installationId: string, value: unknown, auth?: AuthenticatedSubject) {
    const input = groupInput(value);
    return this.transaction(actor, auth, async db => {
      const installation = await this.installation(db, installationId, actor);
      if (installation.revision !== input.expected) return fail(409, 'stale_installation');
      const id = randomUUID();
      try {
        await db.query(`INSERT INTO assignment_groups(id,installation_id,organization_id,label,created_by) VALUES($1,$2,$3,$4,$5)`,
          [id, installation.id, installation.organization_id, input.label, actor]);
      } catch (error) {
        if ((error as { code?: string }).code === '23505') return fail(409, 'group_label_taken');
        throw error;
      }
      return { contract: organizationAssignmentsContract, id, revision: '1', changed: true };
    });
  }

  async changeGroupMember(actor: string, installationId: string, groupId: string, value: unknown, auth?: AuthenticatedSubject) {
    const input = memberInput(value);
    if (!validId(groupId)) return fail(404, 'group_not_found');
    return this.transaction(actor, auth, async db => {
      const installation = await this.installation(db, installationId, actor);
      const group = (await db.query<{ revision: string }>(`SELECT revision::text AS revision FROM assignment_groups
        WHERE id=$1 AND installation_id=$2 FOR UPDATE`, [groupId, installation.id])).rows[0];
      if (!group) return fail(404, 'group_not_found');
      await this.notUnitGroup(db, groupId);
      if (group.revision !== input.expected) return fail(409, 'stale_group');
      let changed: boolean;
      if (input.operation === 'add') {
        await this.openTerm(db, installation.organization_id, input.termId);
        const inserted = await db.query(`INSERT INTO assignment_group_members(id,group_id,installation_id,organization_id,term_id,added_by)
          VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT (group_id,term_id) WHERE ended_at IS NULL DO NOTHING`,
        [randomUUID(), groupId, installation.id, installation.organization_id, input.termId, actor]);
        changed = inserted.rowCount === 1;
      } else {
        const ended = await db.query(`UPDATE assignment_group_members SET ended_at=clock_timestamp(),ended_by=$3,end_reason='removed'
          WHERE group_id=$1 AND term_id=$2 AND ended_at IS NULL`, [groupId, input.termId, actor]);
        changed = ended.rowCount === 1;
      }
      const next = changed ? (await db.query<{ revision: string }>(
        'UPDATE assignment_groups SET revision=revision+1 WHERE id=$1 RETURNING revision::text AS revision', [groupId])).rows[0]!.revision : group.revision;
      return { contract: organizationAssignmentsContract, id: groupId, revision: next, changed };
    });
  }

  async addReason(actor: string, installationId: string, value: unknown, auth?: AuthenticatedSubject) {
    const input = reasonInput(value, Date.now());
    return this.transaction(actor, auth, async db => {
      const installation = await this.installation(db, installationId, actor);
      await this.openTerm(db, installation.organization_id, input.termId);
      if (await this.streamRevision(db, installation.id) !== input.expected) return fail(409, 'stale_authority');
      let groupMember: string | null = null;
      if (input.groupId) {
        const stay = (await db.query<{ id: string }>(`SELECT gm.id FROM assignment_group_members gm JOIN assignment_groups g ON g.id=gm.group_id
          WHERE gm.group_id=$1 AND g.installation_id=$2 AND gm.term_id=$3 AND gm.ended_at IS NULL FOR SHARE OF gm`,
        [input.groupId, installation.id, input.termId])).rows[0];
        if (!stay) return fail(409, 'not_in_group');
        await this.notUnitGroup(db, input.groupId);
        groupMember = stay.id;
      }
      const id = randomUUID();
      try {
        await db.query(`INSERT INTO organization_assignments(id,installation_id,organization_id,term_id,capability,source_kind,group_member_id,expires_at,created_by)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`, [id, installation.id, installation.organization_id, input.termId, input.capability,
          groupMember ? 'group' : 'direct', groupMember, input.expiresAt, actor]);
      } catch (error) {
        if ((error as { code?: string }).code === '23505') return fail(409, 'assignment_exists');
        throw error;
      }
      return { contract: organizationAssignmentsContract, id, revision: await this.streamRevision(db, installation.id), changed: true };
    });
  }

  async endReason(actor: string, installationId: string, assignmentId: string, value: unknown, auth?: AuthenticatedSubject) {
    const expected = endInput(value);
    if (!validId(assignmentId)) return fail(404, 'assignment_not_found');
    return this.transaction(actor, auth, async db => {
      const installation = await this.installation(db, installationId, actor);
      if (await this.streamRevision(db, installation.id) !== expected) return fail(409, 'stale_authority');
      const row = (await db.query<{ ended_at: Date | null }>('SELECT ended_at FROM organization_assignments WHERE id=$1 AND installation_id=$2 FOR UPDATE',
        [assignmentId, installation.id])).rows[0];
      if (!row) return fail(404, 'assignment_not_found');
      if (row.ended_at) return { contract: organizationAssignmentsContract, id: assignmentId, revision: expected, changed: false };
      await db.query(`UPDATE organization_assignments SET ended_at=clock_timestamp(),ended_by=$2,end_reason='ended' WHERE id=$1`, [assignmentId, actor]);
      return { contract: organizationAssignmentsContract, id: assignmentId, revision: await this.streamRevision(db, installation.id), changed: true };
    });
  }

  /** Open reasons and groups in an installation, for its customer administrators. */
  async list(actor: string, installationId: string, auth?: AuthenticatedSubject) {
    return this.transaction(actor, auth, async db => {
      const installation = await this.installation(db, installationId, actor);
      const authorityRevision = await this.streamRevision(db, installation.id);
      const groups = (await db.query<{ id: string; label: string; revision: string; members: string[]; follows_unit: boolean }>(
        `SELECT g.id,g.label,g.revision::text AS revision,COALESCE(array_agg(gm.term_id ORDER BY gm.term_id) FILTER (WHERE gm.id IS NOT NULL),'{}') AS members,
            EXISTS (SELECT 1 FROM organization_unit_app_rules r WHERE r.group_id=g.id) AS follows_unit
          FROM assignment_groups g LEFT JOIN assignment_group_members gm ON gm.group_id=g.id AND gm.ended_at IS NULL
          WHERE g.installation_id=$1 GROUP BY g.id ORDER BY lower(g.label),g.id LIMIT 100`, [installation.id])).rows;
      const reasons = (await db.query<{ id: string; term_id: string; person_id: string; capability: string; source_kind: string; group_id: string | null; starts_at: Date; expires_at: Date }>(
        `SELECT a.id,a.term_id,p.person_id,a.capability,a.source_kind,gm.group_id,a.starts_at,a.expires_at FROM organization_assignments a
          JOIN organization_membership_periods p ON p.id=a.term_id LEFT JOIN assignment_group_members gm ON gm.id=a.group_member_id
          WHERE a.installation_id=$1 AND a.ended_at IS NULL ORDER BY p.person_id,a.capability,a.id LIMIT 500`, [installation.id])).rows;
      return { contract: organizationAssignmentsContract, installationId: installation.id, authorityRevision,
        groups: groups.map(g => ({ id: g.id, label: g.label, revision: g.revision, termIds: g.members, followsUnit: g.follows_unit })),
        assignments: reasons.map(r => ({ id: r.id, termId: r.term_id, personId: r.person_id, capability: r.capability, sourceKind: r.source_kind,
          groupId: r.group_id, startsAt: r.starts_at.toISOString(), expiresAt: r.expires_at.toISOString(),
          expired: r.expires_at.getTime() <= Date.now() })) };
    });
  }
}
