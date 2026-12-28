import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { AuthenticatedSubject } from './auth.js';
import { acrossOrganizations, limitToOrganization } from './company-scope.js';
import { ApplicationError } from './applications.js';
import { lockApplicationManager } from './application-managers.js';
import { OrganizationAssignmentStore, isCapability } from './organization-assignments.js';
import { validId } from './organizations.js';

/** AREQ-001. A member of a customer organization asks for one capability in
 * its installation of an app; an owner or administrator other than the asker
 * approves (adding an ordinary direct reason) or declines. Requests are open
 * for 14 days and then read as expired, with no write. */
export const accessRequestsContract = 'accesslobby.access-requests.v0.1' as const;
export const requestLifetimeMs = 14 * 24 * 60 * 60 * 1000;
const fail = (status: number, code: string): never => { throw new ApplicationError(status, code); };
const object = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
const keysWithin = (body: Record<string, unknown>, required: string[], optional: string[] = []) =>
  required.every(key => key in body) && Object.keys(body).every(key => required.includes(key) || optional.includes(key));
const text = (value: unknown, min: number, max: number) =>
  typeof value === 'string' && value.trim().length >= min && value.trim().length <= max && !/[\u0000-\u0008\u000b-\u001f\u007f]/.test(value);

function requestInput(value: unknown) {
  const body = object(value);
  if (!body || !keysWithin(body, ['capability', 'reason', 'days']) || !isCapability(body.capability) || !text(body.reason, 3, 500) ||
      !Number.isInteger(body.days) || (body.days as number) < 1 || (body.days as number) > 400) return fail(400, 'invalid_access_request');
  return { capability: body.capability, reason: (body.reason as string).trim(), days: body.days as number };
}
function decisionInput(value: unknown) {
  const body = object(value);
  if (!body || !keysWithin(body, ['decision'], ['note']) || (body.decision !== 'approve' && body.decision !== 'decline') ||
      (body.note !== undefined && !text(body.note, 1, 500))) return fail(400, 'invalid_access_decision');
  return { approve: body.decision === 'approve', note: typeof body.note === 'string' ? body.note.trim() : null };
}

type RequestRow = { id: string; term_id: string; person_id: string; capability: string; reason: string; requested_days: number;
  state: string; requested_by: string; requested_at: Date; expires_at: Date; decided_by: string | null; decided_at: Date | null;
  decision_note: string | null; assignment_id: string | null };
const columns = `r.id,r.term_id,p.person_id,r.capability,r.reason,r.requested_days,r.state,r.requested_by,r.requested_at,r.expires_at,
  r.decided_by,r.decided_at,r.decision_note,r.assignment_id`;
function view(row: RequestRow, now = Date.now()) {
  const state = row.state === 'requested' && row.expires_at.getTime() <= now ? 'expired' : row.state;
  return { id: row.id, termId: row.term_id, personId: row.person_id, capability: row.capability, reason: row.reason, days: row.requested_days,
    state, requestedAt: row.requested_at.toISOString(), expiresAt: row.expires_at.toISOString(),
    ...(row.decided_at ? { decidedBy: row.decided_by, decidedAt: row.decided_at.toISOString() } : {}),
    ...(row.decision_note ? { note: row.decision_note } : {}), ...(row.assignment_id ? { assignmentId: row.assignment_id } : {}) };
}

export class AccessRequestStore extends OrganizationAssignmentStore {
  /** A confirmed installation of an active organization and the actor's own open period there. */
  private async memberInstallation(db: PoolClient, installationId: string, actor: string) {
    if (!validId(installationId)) return fail(404, 'installation_not_found');
    const row = (await db.query<{ id: string; organization_id: string; term_id: string }>(`SELECT i.id,i.organization_id,p.id AS term_id
      FROM organization_installations i JOIN organizations o ON o.id=i.organization_id AND o.status='active'
      JOIN organization_memberships m ON m.organization_id=i.organization_id AND m.person_id=$2 AND m.status='active'
      JOIN organization_membership_periods p ON p.organization_id=i.organization_id AND p.person_id=$2 AND p.ended_at IS NULL
      WHERE i.id=$1 AND i.state='confirmed' FOR SHARE OF i, m, p`, [installationId, actor])).rows[0];
    if (!row) return fail(404, 'installation_not_found');
    await limitToOrganization(db, row.organization_id);
    return row;
  }

  async request(actor: string, installationId: string, value: unknown, auth?: AuthenticatedSubject) {
    const input = requestInput(value);
    return this.transaction(actor, auth, async db => {
      const installation = await this.memberInstallation(db, installationId, actor);
      // A request for something the person already holds directly would add nothing.
      const held = await db.query(`SELECT 1 FROM organization_assignments WHERE installation_id=$1 AND term_id=$2 AND capability=$3
        AND source_kind='direct' AND ended_at IS NULL AND expires_at>clock_timestamp()`, [installation.id, installation.term_id, input.capability]);
      if (held.rowCount) return fail(409, 'capability_already_assigned');
      // An open request past its 14 days no longer blocks a new one: it is closed as cancelled first.
      const stale = (await db.query<{ id: string }>(`SELECT id FROM organization_access_requests WHERE installation_id=$1 AND term_id=$2
        AND capability=$3 AND state='requested' FOR UPDATE`, [installation.id, installation.term_id, input.capability])).rows[0];
      if (stale) {
        const open = await db.query('SELECT 1 FROM organization_access_requests WHERE id=$1 AND expires_at>clock_timestamp()', [stale.id]);
        if (open.rowCount) return fail(409, 'access_request_pending');
        await db.query(`UPDATE organization_access_requests SET state='cancelled',decided_by=requested_by,decided_at=clock_timestamp(),
          decision_note='Expired before a decision' WHERE id=$1`, [stale.id]);
      }
      // One person's own limit counts what they asked for in every organization.
      const pending = await acrossOrganizations(db, installation.organization_id, () => db.query(`SELECT count(*)::int AS n
        FROM organization_access_requests WHERE requested_by=$1 AND state='requested' AND expires_at>clock_timestamp()`, [actor]));
      if ((pending.rows[0] as { n: number }).n >= 20) return fail(429, 'too_many_access_requests');
      const id = randomUUID();
      await db.query(`INSERT INTO organization_access_requests(id,installation_id,organization_id,term_id,capability,reason,requested_days,
        requested_by,expires_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,clock_timestamp()+$9::interval)`, [id, installation.id, installation.organization_id,
        installation.term_id, input.capability, input.reason, input.days, actor, `${requestLifetimeMs / 1000} seconds`]);
      return { contract: accessRequestsContract, request: view(await this.row(db, id)), changed: true };
    });
  }

  private async row(db: PoolClient, id: string, lock = false) {
    return (await db.query<RequestRow & { installation_id: string; organization_id: string }>(`SELECT ${columns},r.installation_id,r.organization_id
      FROM organization_access_requests r JOIN organization_membership_periods p ON p.id=r.term_id WHERE r.id=$1${lock ? ' FOR UPDATE OF r' : ''}`, [id])).rows[0]!;
  }

  /** The asker withdraws their own open request. */
  async cancel(actor: string, installationId: string, requestId: string, auth?: AuthenticatedSubject) {
    if (!validId(requestId) || !validId(installationId)) return fail(404, 'access_request_not_found');
    return this.transaction(actor, auth, async db => {
      const found = (await db.query<{ organization_id: string }>('SELECT organization_id FROM organization_access_requests WHERE id=$1 AND installation_id=$2 AND requested_by=$3',
        [requestId, installationId, actor])).rows[0];
      if (!found) return fail(404, 'access_request_not_found');
      await limitToOrganization(db, found.organization_id);
      const row = await this.row(db, requestId, true);
      if (row.state !== 'requested') return { contract: accessRequestsContract, request: view(row), changed: false };
      await db.query(`UPDATE organization_access_requests SET state='cancelled',decided_by=$2,decided_at=clock_timestamp() WHERE id=$1`, [requestId, actor]);
      return { contract: accessRequestsContract, request: view(await this.row(db, requestId)), changed: true };
    });
  }

  /** An owner or administrator of the customer, never the asker, decides once. */
  async decide(actor: string, installationId: string, requestId: string, value: unknown, auth?: AuthenticatedSubject) {
    const input = decisionInput(value);
    if (!validId(requestId)) return fail(404, 'access_request_not_found');
    return this.transaction(actor, auth, async db => {
      const installation = await this.installation(db, installationId, actor);
      const exists = await db.query('SELECT 1 FROM organization_access_requests WHERE id=$1 AND installation_id=$2', [requestId, installation.id]);
      if (!exists.rowCount) return fail(404, 'access_request_not_found');
      const row = await this.row(db, requestId, true);
      if (row.requested_by === actor.toLowerCase()) return fail(403, 'own_access_request');
      if (row.state !== 'requested' || row.expires_at.getTime() <= Date.now()) return fail(409, 'access_request_closed');
      let assignmentId: string | null = null;
      if (input.approve) {
        await this.openTerm(db, installation.organization_id, row.term_id);
        await this.streamRevision(db, installation.id);
        assignmentId = randomUUID();
        try {
          await db.query(`INSERT INTO organization_assignments(id,installation_id,organization_id,term_id,capability,source_kind,expires_at,created_by)
            VALUES($1,$2,$3,$4,$5,'direct',clock_timestamp()+make_interval(days => $6),$7)`,
          [assignmentId, installation.id, installation.organization_id, row.term_id, row.capability, row.requested_days, actor]);
        } catch (error) {
          if ((error as { code?: string }).code === '23505') return fail(409, 'capability_already_assigned');
          throw error;
        }
      }
      await db.query(`UPDATE organization_access_requests SET state=$2,decided_by=$3,decided_at=clock_timestamp(),decision_note=$4,assignment_id=$5
        WHERE id=$1`, [requestId, input.approve ? 'approved' : 'declined', actor, input.note, assignmentId]);
      return { contract: accessRequestsContract, request: view(await this.row(db, requestId)), changed: true };
    });
  }

  /** Administrators see open requests; any other member sees only their own. */
  async listForInstallation(actor: string, installationId: string, auth?: AuthenticatedSubject) {
    if (!validId(installationId)) return fail(404, 'installation_not_found');
    return this.transaction(actor, auth, async db => {
      const installation = (await db.query<{ id: string; organization_id: string }>(`SELECT id,organization_id FROM organization_installations
        WHERE id=$1 AND state='confirmed'`, [installationId])).rows[0];
      if (!installation) return fail(404, 'installation_not_found');
      const manages = await lockApplicationManager(db, { owner_person_id: '', owner_organization_id: installation.organization_id }, actor);
      if (manages) await limitToOrganization(db, installation.organization_id);
      else await this.memberInstallation(db, installationId, actor);
      const rows = (await db.query<RequestRow>(`SELECT ${columns} FROM organization_access_requests r JOIN organization_membership_periods p ON p.id=r.term_id
        WHERE r.installation_id=$1 AND ($2::boolean OR r.requested_by=$3)
          AND (r.state='requested' OR r.requested_at>clock_timestamp()-interval '90 days')
        ORDER BY (r.state='requested' AND r.expires_at>clock_timestamp()) DESC, r.requested_at DESC, r.id LIMIT 100`,
      [installation.id, manages, actor])).rows;
      return { contract: accessRequestsContract, installationId: installation.id, canDecide: manages, requests: rows.map(row => view(row)) };
    });
  }
}
