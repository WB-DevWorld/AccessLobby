import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { AuthenticatedSubject } from './auth.js';
import { ApplicationError, currentGrantOwnerAuthentication, lockApplicationOwnerClientAuthentication } from './applications.js';
import { lockApplicationManager } from './application-managers.js';
import { validId } from './organizations.js';
import { managersInTime } from './organization-managers.js';

/** OWN-002 (audit EX03): a personal app's owner hands it to an
 * organization; that organization's owners or administrators accept or
 * decline. Nothing changes until acceptance. Lock order everywhere:
 * calling client, application, transfer, organization, membership, person. */
export const applicationTransfersContract = 'accesslobby.application-transfers.v0.1' as const;
export const applicationTransferLifetimeMs = 7 * 24 * 60 * 60 * 1000;
export const pendingTransfersPerOrganization = 25;
const fail = (status: number, code: string): never => { throw new ApplicationError(status, code); };

interface TransferRow {
  id: string; application_id: string; client_id: string; application_name: string; from_person_id: string;
  to_organization_id: string; organization_name: string; status: string; created_at: Date; expires_at: Date;
}
const transferSelect = `SELECT t.id,t.application_id,a.client_id,a.name AS application_name,t.from_person_id,
  t.to_organization_id,o.name AS organization_name,t.status,t.created_at,t.expires_at
  FROM application_transfers t JOIN applications a ON a.id=t.application_id JOIN organizations o ON o.id=t.to_organization_id`;
const present = (row: TransferRow) => ({ id: row.id, applicationId: row.application_id, clientId: row.client_id,
  applicationName: row.application_name, fromPersonId: row.from_person_id, organizationId: row.to_organization_id,
  organizationName: row.organization_name, status: row.status, createdAt: row.created_at.toISOString(), expiresAt: row.expires_at.toISOString() });

function organizationInput(value: unknown): string {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return fail(400, 'invalid_transfer_request');
  const body = value as Record<string, unknown>;
  if (Object.keys(body).length !== 1 || !validId(body.organizationId)) return fail(400, 'invalid_transfer_request');
  return (body.organizationId as string).toLowerCase();
}
function decisionInput(value: unknown): 'accept' | 'decline' {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return fail(400, 'invalid_transfer_decision');
  const body = value as Record<string, unknown>;
  if (Object.keys(body).length !== 1 || (body.decision !== 'accept' && body.decision !== 'decline')) return fail(400, 'invalid_transfer_decision');
  return body.decision;
}

export class ApplicationTransferStore {
  constructor(private readonly pool: Pool) {}

  private async transaction<T>(actor: string, auth: AuthenticatedSubject | undefined, work: (db: PoolClient) => Promise<T>): Promise<T> {
    if (!validId(actor)) return fail(401, 'session_ended');
    const db = await this.pool.connect();
    try {
      await db.query('BEGIN');
      await db.query("SET LOCAL statement_timeout='5000ms'");
      await lockApplicationOwnerClientAuthentication(db, auth);
      const result = await work(db);
      await this.person(db, actor, auth);
      await db.query('COMMIT');
      return result;
    } catch (error) { await db.query('ROLLBACK'); throw error; }
    finally { db.release(); }
  }

  /** Current authentication of the acting person, held for the transaction. */
  private async person(db: PoolClient, actor: string, auth?: AuthenticatedSubject) {
    const person = (await db.query<{ status: string; session_not_before: string }>(
      'SELECT status,session_not_before FROM persons WHERE id=$1 FOR SHARE', [actor])).rows[0];
    if (!person) return fail(403, 'application_owner_unavailable');
    await currentGrantOwnerAuthentication(db, actor, person, auth);
  }

  /** A request past its lifetime is closed as expired before anything reads or adds one. */
  private async expire(db: PoolClient, _where: 'application', id: string) {
    await db.query(`UPDATE application_transfers SET status='expired',decided_at=clock_timestamp()
      WHERE application_id=$1 AND status='pending' AND expires_at<=clock_timestamp()`, [id]);
  }

  private async personalApp(db: PoolClient, appId: string, actor: string) {
    if (!validId(appId)) return fail(404, 'application_not_found');
    const app = (await db.query<{ id: string; owner_person_id: string; owner_organization_id: string | null; status: string }>(
      'SELECT id,owner_person_id,owner_organization_id,status FROM applications WHERE id=$1 FOR UPDATE', [appId])).rows[0];
    if (!app || !await lockApplicationManager(db, app, actor)) return fail(404, 'application_not_found');
    return app;
  }

  async request(actor: string, appId: string, value: unknown, auth?: AuthenticatedSubject) {
    const organizationId = organizationInput(value);
    return this.transaction(actor, auth, async db => {
      const app = await this.personalApp(db, appId, actor);
      if (app.owner_organization_id) return fail(409, 'application_already_organization_owned');
      if (app.status === 'cancelled') return fail(409, 'application_transfer_unavailable');
      // The requester must belong to the organization; otherwise its existence is not disclosed.
      const organization = (await db.query<{ status: string }>('SELECT status FROM organizations WHERE id=$1 FOR SHARE', [organizationId])).rows[0];
      const member = organization?.status === 'active' ? (await db.query(`SELECT 1 FROM organization_memberships
        WHERE organization_id=$1 AND person_id=$2 AND status='active' FOR SHARE`, [organizationId, actor])).rowCount : 0;
      if (!member) return fail(404, 'organization_not_found');
      await this.person(db, actor, auth);
      await this.expire(db, 'application', app.id);
      const pending = await db.query('SELECT 1 FROM application_transfers WHERE application_id=$1 AND status=\'pending\'', [app.id]);
      if (pending.rowCount) return fail(409, 'application_transfer_pending');
      const queued = await db.query<{ count: number }>(`SELECT count(*)::int AS count FROM application_transfers
        WHERE to_organization_id=$1 AND status='pending' AND expires_at>clock_timestamp()`, [organizationId]);
      if ((queued.rows[0]?.count ?? 0) >= pendingTransfersPerOrganization) return fail(429, 'too_many_pending_transfers');
      const id = randomUUID();
      try {
        await db.query(`INSERT INTO application_transfers(id,application_id,from_person_id,to_organization_id,status,expires_at)
          VALUES($1,$2,$3,$4,'pending',clock_timestamp()+($5::bigint * interval '1 millisecond'))`,
        [id, app.id, actor, organizationId, applicationTransferLifetimeMs]);
      } catch (error) {
        if ((error as { code?: string }).code === '23505') return fail(409, 'application_transfer_pending');
        throw error;
      }
      await this.event(db, app.id, actor, 'application.transfer_requested');
      const row = (await db.query<TransferRow>(`${transferSelect} WHERE t.id=$1`, [id])).rows[0]!;
      return { contract: applicationTransfersContract, transfer: present(row) };
    });
  }

  /** The app's pending request, for anyone who manages the app. */
  async forApplication(actor: string, appId: string, auth?: AuthenticatedSubject) {
    return this.transaction(actor, auth, async db => {
      const app = await this.personalApp(db, appId, actor);
      await this.expire(db, 'application', app.id);
      const row = (await db.query<TransferRow>(`${transferSelect} WHERE t.application_id=$1 AND t.status='pending'`, [app.id])).rows[0];
      const owner = app.owner_organization_id ? (await db.query<{ id: string; name: string }>(
        'SELECT id,name FROM organizations WHERE id=$1', [app.owner_organization_id])).rows[0] ?? null : null;
      // What the owner page offers: organizations the person belongs to, for a
      // personal app with no request waiting. Bounded; the page shows only these.
      const eligible = !owner && !row && app.owner_person_id === actor.toLowerCase() ? (await db.query<{ id: string; name: string }>(
        `SELECT o.id,o.name FROM organization_memberships m JOIN organizations o ON o.id=m.organization_id
          WHERE m.person_id=$1 AND m.status='active' AND o.status='active' ORDER BY o.name,o.id LIMIT 50`, [actor])).rows : [];
      return { contract: applicationTransfersContract, applicationId: app.id,
        owner: owner ? { kind: 'organization' as const, organizationId: owner.id, organizationName: owner.name } : { kind: 'person' as const },
        transfer: row ? present(row) : null, eligibleOrganizations: eligible.map(org => ({ id: org.id, name: org.name })) };
    });
  }

  async cancel(actor: string, appId: string, auth?: AuthenticatedSubject) {
    return this.transaction(actor, auth, async db => {
      const app = await this.personalApp(db, appId, actor);
      await this.expire(db, 'application', app.id);
      const row = (await db.query<{ id: string }>(`UPDATE application_transfers SET status='cancelled',decided_at=clock_timestamp()
        WHERE application_id=$1 AND status='pending' RETURNING id`, [app.id])).rows[0];
      if (!row) return fail(404, 'application_transfer_not_found');
      await this.event(db, app.id, actor, 'application.transfer_cancelled');
      return { contract: applicationTransfersContract, transferId: row.id, status: 'cancelled' };
    });
  }

  /** Requests waiting for an organization, for its owners and administrators. */
  async incoming(actor: string, organizationId: string, auth?: AuthenticatedSubject) {
    if (!validId(organizationId)) return fail(404, 'organization_not_found');
    const org = organizationId.toLowerCase();
    return this.transaction(actor, auth, async db => {
      if (!await lockApplicationManager(db, { owner_person_id: '', owner_organization_id: org }, actor)) return fail(404, 'organization_not_found');
      const rows = (await db.query<TransferRow>(`${transferSelect} WHERE t.to_organization_id=$1 AND t.status='pending'
        AND t.expires_at>clock_timestamp() ORDER BY t.created_at,t.id LIMIT $2`, [org, pendingTransfersPerOrganization])).rows;
      return { contract: applicationTransfersContract, organizationId: org, transfers: rows.map(present) };
    });
  }

  async decide(actor: string, transferId: string, value: unknown, auth?: AuthenticatedSubject) {
    if (!validId(transferId)) return fail(404, 'application_transfer_not_found');
    const decision = decisionInput(value);
    return this.transaction(actor, auth, async db => {
      const found = (await db.query<{ application_id: string }>('SELECT application_id FROM application_transfers WHERE id=$1', [transferId])).rows[0];
      if (!found) return fail(404, 'application_transfer_not_found');
      // Application first, as every application writer does, then the request.
      const app = (await db.query<{ id: string; owner_person_id: string; owner_organization_id: string | null }>(
        'SELECT id,owner_person_id,owner_organization_id FROM applications WHERE id=$1 FOR UPDATE', [found.application_id])).rows[0]!;
      const transfer = (await db.query<{ status: string; expires_at: Date; from_person_id: string; to_organization_id: string }>(
        'SELECT status,expires_at,from_person_id,to_organization_id FROM application_transfers WHERE id=$1 FOR UPDATE', [transferId])).rows[0]!;
      // Only the receiving organization's managers learn that a request exists.
      if (!await lockApplicationManager(db, { owner_person_id: '', owner_organization_id: transfer.to_organization_id }, actor)) {
        return fail(404, 'application_transfer_not_found');
      }
      if (transfer.status !== 'pending' || transfer.expires_at.getTime() <= Date.now()) return fail(409, 'application_transfer_closed');
      // The app must still be the requester's own: a change since the request voids it.
      if (app.owner_organization_id || app.owner_person_id !== transfer.from_person_id) return fail(409, 'application_transfer_closed');
      await this.person(db, actor, auth);
      if (decision === 'accept') {
        if (!await managersInTime(db, transfer.to_organization_id)) return fail(409, 'managers_required');
        await db.query('UPDATE applications SET owner_organization_id=$2 WHERE id=$1', [app.id, transfer.to_organization_id]);
      }
      await db.query(`UPDATE application_transfers SET status=$2,decided_by=$3,decided_at=clock_timestamp() WHERE id=$1`,
        [transferId, decision === 'accept' ? 'accepted' : 'declined', actor]);
      await this.event(db, app.id, actor, decision === 'accept' ? 'application.transfer_accepted' : 'application.transfer_declined');
      return { contract: applicationTransfersContract, transferId, applicationId: app.id,
        organizationId: transfer.to_organization_id, status: decision === 'accept' ? 'accepted' : 'declined' };
    });
  }

  private async event(db: PoolClient, appId: string, actor: string, action: string) {
    await db.query('INSERT INTO application_events (application_id, actor_person_id, action) VALUES ($1,$2,$3)', [appId, actor, action]);
  }
}
