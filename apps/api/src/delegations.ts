import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { AuthenticatedSubject } from './auth.js';
import { limitToOrganization } from './company-scope.js';
import { ApplicationError } from './applications.js';
import { lockApplicationManager } from './application-managers.js';
import { OrganizationAssignmentStore, isCapability, ownReasons } from './organization-assignments.js';
import { validId } from './organizations.js';

/** DLG-001. A member hands one capability they hold in an installation to a
 * colleague in the same organization for up to 30 days, starting now or
 * within 90 days. It counts only while the giver still holds the capability
 * through their own reason, and is never passed on. The giver or the
 * customer's administrators can end it early. */
export const delegationsContract = 'accesslobby.delegations.v0.1' as const;
const day = 24 * 60 * 60 * 1000;
const maxOpenPerGiver = 3;
const fail = (status: number, code: string): never => { throw new ApplicationError(status, code); };
const object = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
const instant = (value: unknown) => typeof value === 'string' && /Z$/.test(value) ? Date.parse(value) : NaN;

function delegationInput(value: unknown, now: number) {
  const body = object(value);
  const allowed = ['delegatePersonId', 'capability', 'endsAt', 'startsAt', 'note'];
  if (!body || !['delegatePersonId', 'capability', 'endsAt'].every(key => key in body) || Object.keys(body).some(key => !allowed.includes(key)) ||
      !validId(body.delegatePersonId) || !isCapability(body.capability)) return fail(400, 'invalid_delegation');
  const startsAt = body.startsAt === undefined ? now : instant(body.startsAt), endsAt = instant(body.endsAt);
  const note = typeof body.note === 'string' ? body.note.trim() : null;
  if (!Number.isFinite(startsAt) || !Number.isFinite(endsAt) || startsAt < now - 60_000 || startsAt > now + 90 * day ||
      endsAt <= startsAt || endsAt > startsAt + 30 * day || endsAt <= now ||
      (body.note !== undefined && (!note || note.length > 200 || /[\u0000-\u001f\u007f]/.test(note)))) return fail(400, 'invalid_delegation');
  return { delegate: (body.delegatePersonId as string).toLowerCase(), capability: body.capability, startsAt: new Date(Math.max(startsAt, now)),
    endsAt: new Date(endsAt), note };
}

type Row = { id: string; delegator_person_id: string; delegate_person_id: string; capability: string; starts_at: Date; ends_at: Date; note: string | null };
const view = (row: Row) => ({ id: row.id, delegatorPersonId: row.delegator_person_id, delegatePersonId: row.delegate_person_id,
  capability: row.capability, startsAt: row.starts_at.toISOString(), endsAt: row.ends_at.toISOString(), ...(row.note ? { note: row.note } : {}) });
const select = `SELECT d.id,g.person_id AS delegator_person_id,r.person_id AS delegate_person_id,d.capability,d.starts_at,d.ends_at,d.note
  FROM organization_delegations d JOIN organization_membership_periods g ON g.id=d.delegator_term_id
  JOIN organization_membership_periods r ON r.id=d.delegate_term_id`;

export class DelegationStore extends OrganizationAssignmentStore {
  /** The actor's own open period in a confirmed installation's organization. */
  private async memberTerm(db: PoolClient, installationId: string, person: string) {
    if (!validId(installationId)) return fail(404, 'installation_not_found');
    return (await db.query<{ installation_id: string; organization_id: string; term_id: string }>(`SELECT i.id AS installation_id,i.organization_id,p.id AS term_id
      FROM organization_installations i JOIN organizations o ON o.id=i.organization_id AND o.status='active'
      JOIN organization_memberships m ON m.organization_id=i.organization_id AND m.person_id=$2 AND m.status='active'
      JOIN organization_membership_periods p ON p.organization_id=i.organization_id AND p.person_id=$2 AND p.ended_at IS NULL
      WHERE i.id=$1 AND i.state='confirmed' FOR SHARE OF i, m, p`, [installationId, person])).rows[0];
  }

  async delegate(actor: string, installationId: string, value: unknown, auth?: AuthenticatedSubject) {
    const input = delegationInput(value, Date.now());
    return this.transaction(actor, auth, async db => {
      const giver = await this.memberTerm(db, installationId, actor);
      if (!giver) return fail(404, 'installation_not_found');
      await limitToOrganization(db, giver.organization_id);
      if (input.delegate === actor.toLowerCase()) return fail(400, 'invalid_delegation');
      const receiver = await this.memberTerm(db, installationId, input.delegate);
      if (!receiver) return fail(404, 'delegate_not_found');
      // Only what the giver holds of their own right now; a delegation is never passed on.
      if (!(await ownReasons(db, giver.installation_id, giver.term_id, input.capability)).length) return fail(403, 'capability_not_held');
      const open = (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM organization_delegations
        WHERE delegator_term_id=$1 AND ended_at IS NULL AND ends_at>clock_timestamp()`, [giver.term_id])).rows[0]!.n;
      if (open >= maxOpenPerGiver) return fail(429, 'too_many_delegations');
      const id = randomUUID();
      await db.query(`INSERT INTO organization_delegations(id,installation_id,organization_id,delegator_term_id,delegate_term_id,capability,starts_at,ends_at,note,created_by)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`, [id, giver.installation_id, giver.organization_id, giver.term_id, receiver.term_id, input.capability,
        input.startsAt, input.endsAt, input.note, actor]);
      return { contract: delegationsContract, delegation: view((await db.query<Row>(`${select} WHERE d.id=$1`, [id])).rows[0]!), changed: true };
    });
  }

  /** The giver withdraws, or a customer administrator ends it. */
  async endDelegation(actor: string, installationId: string, delegationId: string, auth?: AuthenticatedSubject) {
    if (!validId(installationId) || !validId(delegationId)) return fail(404, 'delegation_not_found');
    return this.transaction(actor, auth, async db => {
      const row = (await db.query<{ organization_id: string; giver: string; ended_at: Date | null }>(`SELECT d.organization_id,g.person_id AS giver,d.ended_at
        FROM organization_delegations d JOIN organization_membership_periods g ON g.id=d.delegator_term_id
        WHERE d.id=$1 AND d.installation_id=$2 FOR UPDATE OF d`, [delegationId, installationId])).rows[0];
      if (!row) return fail(404, 'delegation_not_found');
      const giver = row.giver === actor.toLowerCase();
      if (!giver && !await lockApplicationManager(db, { owner_person_id: '', owner_organization_id: row.organization_id }, actor)) {
        return fail(404, 'delegation_not_found');
      }
      await limitToOrganization(db, row.organization_id);
      if (row.ended_at) return { contract: delegationsContract, id: delegationId, changed: false };
      await db.query(`UPDATE organization_delegations SET ended_at=clock_timestamp(),ended_by=$2,end_reason=$3 WHERE id=$1`,
        [delegationId, actor, giver ? 'withdrawn' : 'ended_by_administrator']);
      return { contract: delegationsContract, id: delegationId, changed: true };
    });
  }

  /** Administrators see every open delegation; anyone else, those they gave or received. */
  async listDelegations(actor: string, installationId: string, auth?: AuthenticatedSubject) {
    if (!validId(installationId)) return fail(404, 'installation_not_found');
    return this.transaction(actor, auth, async db => {
      const installation = (await db.query<{ organization_id: string }>(`SELECT organization_id FROM organization_installations
        WHERE id=$1 AND state='confirmed'`, [installationId])).rows[0];
      if (!installation) return fail(404, 'installation_not_found');
      const manages = await lockApplicationManager(db, { owner_person_id: '', owner_organization_id: installation.organization_id }, actor);
      if (!manages && !await this.memberTerm(db, installationId, actor)) return fail(404, 'installation_not_found');
      await limitToOrganization(db, installation.organization_id);
      const rows = (await db.query<Row>(`${select} WHERE d.installation_id=$1 AND d.ended_at IS NULL AND d.ends_at>clock_timestamp()
        AND ($2::boolean OR g.person_id=$3 OR r.person_id=$3) ORDER BY d.starts_at,d.id LIMIT 200`, [installationId, manages, actor])).rows;
      return { contract: delegationsContract, installationId, delegations: rows.map(view) };
    });
  }
}
