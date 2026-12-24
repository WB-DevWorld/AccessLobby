import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { lockApplicationManager, managedApplicationPredicate } from './application-managers.js';
import type { AuthenticatedSubject } from './auth.js';
import { MachineIdentityStore, machineAppPermissionState, machineIdentitiesContract, machineIdentityState, type MachineAppPermissionState, type MachineIdentityState } from './machine-identities.js';
import { OperatorError } from './operators.js';
import { validId } from './organizations.js';

export const applicationMachineAccessContract = 'accesslobby.application-machine-access.v0.1' as const;
export const machineAppPermissionDays = 365;
/** Questions and yeses one service or agent may have open at a time. */
export const machineAppPermissionMaxOpen = 20;
/** After a no, the same service may not ask for the same app again for this long. */
export const machineAppRefusalDays = 30;
const listLimit = 100;
const clientPattern = /^[a-z0-9_-]{1,80}$/;
const fail = (status: number, code: string): never => { throw new OperatorError(status, code); };
const exactly = (value: unknown, keys: string[]): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).length === keys.length && Object.keys(value).every(key => keys.includes(key));
const confirmed = (value: unknown) => exactly(value, ['confirm']) && value.confirm === true;

type Answer = { answer: 'approved'; access: 'read' | 'write'; days: number } | { answer: 'refused' | 'ended' };
export function parseMachineAppAnswer(input: unknown): Answer {
  if (exactly(input, ['answer']) && (input.answer === 'refused' || input.answer === 'ended')) return { answer: input.answer };
  if (exactly(input, ['answer', 'access', 'days']) && input.answer === 'approved' && (input.access === 'read' || input.access === 'write') &&
      Number.isSafeInteger(input.days) && (input.days as number) >= 1 && (input.days as number) <= machineAppPermissionDays) {
    return { answer: 'approved', access: input.access, days: input.days as number };
  }
  return fail(400, 'invalid_machine_app_answer');
}

/** A yes past its end date, or given by an owner who no longer has the app, makes room for a new question. */
const closeLapsed = (db: PoolClient, identityId: string) => db.query(`UPDATE machine_app_permissions SET status='ended',ended_side='lapsed',ended_at=clock_timestamp()
  WHERE id IN (SELECT g.id FROM machine_app_permissions g JOIN applications a ON a.id=g.application_id WHERE g.machine_identity_id=$1 AND g.status='approved'
    AND (g.expires_at<=clock_timestamp() OR a.owner_organization_id IS DISTINCT FROM g.app_owner_organization_id
      OR (g.app_owner_organization_id IS NULL AND a.owner_person_id<>g.app_owner_person_id)))`, [identityId]);

/**
 * MID-003. The side of the service or agent. Only an organization's own may
 * ask, so that the app's owner always sees which organization is asking, and
 * only after AccessLobby approved it.
 */
export class MachineAppRequestStore extends MachineIdentityStore {
  constructor(pool: Pool) { super(pool); }

  /** Body `{ "clientId": "<app>", "access": "read" | "write" }`. */
  async request(personId: string, actor: AuthenticatedSubject, id: unknown, input: unknown) {
    if (!exactly(input, ['clientId', 'access']) || typeof input.clientId !== 'string' || !clientPattern.test(input.clientId) ||
        (input.access !== 'read' && input.access !== 'write')) return fail(400, 'invalid_machine_app_request');
    const { clientId, access } = input;
    return this.inTransaction(actor, async db => {
      const row = await this.managed(db, personId, actor, id, 'UPDATE');
      if (!row.owner_organization_id) return fail(409, 'machine_app_organization_required');
      const state = (await db.query<{ state: MachineIdentityState }>(`SELECT ${machineIdentityState} AS state FROM machine_identities m WHERE m.id=$1`, [row.id])).rows[0]!.state;
      if (['rejected', 'stopped', 'expired'].includes(state)) return fail(409, 'machine_identity_closed');
      if (state !== 'approved' && state !== 'no_app_available') return fail(409, 'machine_identity_not_approved');
      const app = (await db.query<{ id: string; owner_organization_id: string | null }>(`SELECT id,owner_organization_id FROM applications
        WHERE client_id=$1 AND status='active' AND trust_class='first_party' AND client_id<>'accesslobby-web' FOR SHARE`, [clientId])).rows[0];
      if (!app) return fail(404, 'machine_app_not_found');
      if (app.owner_organization_id === row.owner_organization_id) return fail(409, 'machine_app_same_owner');
      await closeLapsed(db, row.id);
      const past = (await db.query<{ open: number; same_open: string | null; refused: boolean }>(`SELECT count(*) FILTER (WHERE status IN ('requested','approved'))::int AS open,
          max(status) FILTER (WHERE application_id=$2 AND status IN ('requested','approved')) AS same_open,
          coalesce(bool_or(application_id=$2 AND status='refused' AND decided_at>clock_timestamp()-make_interval(days => $3)),false) AS refused
        FROM machine_app_permissions WHERE machine_identity_id=$1`, [row.id, app.id, machineAppRefusalDays])).rows[0]!;
      const changed = past.same_open === null;
      if (changed) {
        if (past.refused) return fail(409, 'machine_app_refused_recently');
        if (past.open >= machineAppPermissionMaxOpen) return fail(409, 'machine_app_limit_reached');
        await db.query('INSERT INTO machine_app_permissions(id,machine_identity_id,application_id,requested_access,requested_by) VALUES($1,$2,$3,$4,$5)',
          [randomUUID(), row.id, app.id, access, personId]);
      }
      const identity = await this.read(db, row.id);
      await this.person(db, personId, actor, 'share');
      return { contract: machineIdentitiesContract, identity, changed };
    });
  }

  /** Body `{ "confirm": true }`: takes back a question, or gives up a yes. */
  async withdraw(personId: string, actor: AuthenticatedSubject, id: unknown, permissionId: unknown, input: unknown) {
    if (!confirmed(input)) return fail(400, 'invalid_machine_app_request');
    if (!validId(permissionId)) return fail(404, 'machine_app_request_not_found');
    return this.inTransaction(actor, async db => {
      const row = await this.managed(db, personId, actor, id, 'UPDATE');
      const permission = (await db.query<{ status: string }>('SELECT status FROM machine_app_permissions WHERE id=$1 AND machine_identity_id=$2 FOR UPDATE',
        [permissionId, row.id])).rows[0];
      if (!permission) return fail(404, 'machine_app_request_not_found');
      const changed = permission.status === 'requested' || permission.status === 'approved';
      if (changed) await db.query(`UPDATE machine_app_permissions SET status='ended',ended_side='requester',ended_by=$2,ended_at=clock_timestamp() WHERE id=$1`,
        [permissionId, personId]);
      const identity = await this.read(db, row.id);
      await this.person(db, personId, actor, 'share');
      return { contract: machineIdentitiesContract, identity, changed };
    });
  }

  /** The app's side: which services and agents of others asked to use it, or may. */
  async forApplication(personId: string, actor: AuthenticatedSubject, applicationId: unknown) {
    return this.inTransaction(actor, async db => {
      const app = await this.application(db, personId, actor, applicationId);
      return this.applicationView(db, app);
    });
  }

  /** The app's current managers say yes until an end date, say no, or end an earlier yes. */
  async answer(personId: string, actor: AuthenticatedSubject, applicationId: unknown, permissionId: unknown, input: unknown) {
    const body = parseMachineAppAnswer(input);
    return this.inTransaction(actor, async db => {
      const app = await this.application(db, personId, actor, applicationId);
      const row = validId(permissionId) ? (await db.query<{ id: string; status: string; requested_access: string; access: string | null; machine_state: MachineIdentityState }>(
        `SELECT g.id,g.status,g.requested_access,g.access,${machineIdentityState} AS machine_state FROM machine_app_permissions g JOIN machine_identities m ON m.id=g.machine_identity_id
          WHERE g.id=$1 AND g.application_id=$2 FOR UPDATE OF g`, [permissionId, app.id])).rows[0] : undefined;
      if (!row) return fail(404, 'machine_app_request_not_found');
      // The same answer again changes nothing.
      const same = row.status === body.answer && (body.answer !== 'approved' || row.access === body.access);
      if (!same) {
        if (row.status !== (body.answer === 'ended' ? 'approved' : 'requested')) return fail(409, 'machine_app_request_closed');
        if (body.answer === 'approved') {
          if (!['approved', 'no_app_available'].includes(row.machine_state)) return fail(409, 'machine_app_service_unavailable');
          if (app.status !== 'active') return fail(409, 'machine_app_unavailable');
          if (body.access === 'write' && row.requested_access === 'read') return fail(400, 'invalid_machine_app_answer');
          await db.query(`UPDATE machine_app_permissions SET status='approved',access=$2,decided_by=$3,decided_at=now(),expires_at=now()+make_interval(days => $4),
            app_owner_person_id=$5,app_owner_organization_id=$6 WHERE id=$1`,
          [row.id, body.access, personId, body.days, app.owner_organization_id ? null : app.owner_person_id, app.owner_organization_id]);
        } else if (body.answer === 'refused') {
          await db.query(`UPDATE machine_app_permissions SET status='refused',decided_by=$2,decided_at=clock_timestamp() WHERE id=$1`, [row.id, personId]);
        } else await db.query(`UPDATE machine_app_permissions SET status='ended',ended_side='app',ended_by=$2,ended_at=clock_timestamp() WHERE id=$1`, [row.id, personId]);
      }
      const view = await this.applicationView(db, app);
      await this.person(db, personId, actor, 'share');
      return { ...view, changed: !same };
    });
  }

  private async application(db: PoolClient, personId: string, actor: AuthenticatedSubject, id: unknown) {
    const app = validId(personId) && validId(id) ? (await db.query<{ id: string; name: string; status: string; owner_person_id: string; owner_organization_id: string | null }>(
      `SELECT id,name,status,owner_person_id,owner_organization_id FROM applications a WHERE id=$1 AND ${managedApplicationPredicate('a', '$2')} FOR SHARE`, [id, personId])).rows[0] : undefined;
    if (!app || !await lockApplicationManager(db, app, personId)) return fail(404, 'application_not_found');
    await this.person(db, personId, actor, 'share');
    return app;
  }

  private async applicationView(db: PoolClient, app: { id: string; name: string }) {
    const rows = (await db.query<{ id: string; kind: 'service' | 'ai_agent'; name: string; purpose: string; organization_id: string; organization_name: string;
      requested_access: 'read' | 'write'; access: 'read' | 'write' | null; state: MachineAppPermissionState; machine_state: MachineIdentityState;
      requested_at: Date; decided_at: Date | null; expires_at: Date | null; ended_at: Date | null }>(
      `SELECT g.id,m.kind,m.name,m.purpose,o.id AS organization_id,o.name AS organization_name,g.requested_access,g.access,${machineAppPermissionState} AS state,
          ${machineIdentityState} AS machine_state,g.requested_at,g.decided_at,g.expires_at,g.ended_at
        FROM machine_app_permissions g JOIN applications a ON a.id=g.application_id JOIN machine_identities m ON m.id=g.machine_identity_id
          JOIN organizations o ON o.id=m.owner_organization_id
        WHERE g.application_id=$1 ORDER BY CASE g.status WHEN 'requested' THEN 0 WHEN 'approved' THEN 1 ELSE 2 END,g.requested_at DESC,g.id LIMIT $2`, [app.id, listLimit + 1])).rows;
    return { contract: applicationMachineAccessContract, application: { id: app.id, name: app.name }, truncated: rows.length > listLimit,
      services: rows.slice(0, listLimit).map(row => ({ id: row.id, kind: row.kind, name: row.name, purpose: row.purpose,
        organization: { id: row.organization_id, name: row.organization_name }, requestedAccess: row.requested_access, access: row.access,
        state: row.state,
        // A yes is not the whole story: the service itself may be stopped or waiting.
        serviceWorking: row.machine_state === 'approved' || row.machine_state === 'no_app_available',
        requestedAt: row.requested_at.toISOString(), decidedAt: row.decided_at?.toISOString() ?? null,
        expiresAt: row.expires_at?.toISOString() ?? null, endedAt: row.ended_at?.toISOString() ?? null })) };
  }
}
