import { randomUUID } from 'node:crypto';
import { currentOperatorRole } from './operator-role-status.js';
import type { Pool, PoolClient } from 'pg';
import type { AuthenticatedSubject } from './auth.js';
import { AccountSessionsStore } from './account-sessions.js';
import { currentOperatorAuthentication, lockOperatorClientAuthentication } from './operator-authentication.js';
import { OperatorError, OperatorStore, validOperatorReference } from './operators.js';
import { validId } from './organizations.js';

export const accountDeletionContract = 'accesslobby.account-deletion.v0.1' as const;
export const adminDeletionRequestsContract = 'accesslobby.admin-deletion-requests.v0.1' as const;
/** The promise shown to the person: an operator completes the request within this many days. */
export const deletionDueDays = 30;
const pageSize = 25;
const fail = (status: number, code: string): never => { throw new OperatorError(status, code); };
const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);

type Status = 'requested' | 'cancelled' | 'completed' | 'declined';
interface RequestRow { id: string; person_id: string; status: Status; requested_at: Date; closed_at: Date | null }
const dueAt = (requestedAt: Date) => new Date(requestedAt.getTime() + deletionDueDays * 86_400_000).toISOString();
const view = (row: RequestRow) => ({ id: row.id, status: row.status, requestedAt: row.requested_at.toISOString(),
  dueAt: dueAt(row.requested_at), closedAt: row.closed_at?.toISOString() ?? null });

/**
 * DAT-001. The person's side: ask for deletion of the AccessLobby account,
 * see the request, and cancel it while it is still open. Only the person's
 * own current first-party browser session may do this.
 */
export class AccountDeletionStore extends AccountSessionsStore {
  constructor(private readonly deletionPool: Pool) { super(deletionPool); }

  private async inTransaction<T>(personId: string, actor: AuthenticatedSubject, lock: 'share' | 'update', work: (db: PoolClient) => Promise<T>) {
    const db = await this.deletionPool.connect();
    try {
      await db.query('BEGIN');
      await db.query("SET LOCAL statement_timeout = '5000ms'");
      await this.person(db, personId, actor, lock);
      const result = await work(db);
      await db.query('COMMIT');
      if (actor.expiresAt! <= Math.floor(Date.now() / 1000)) return fail(401, 'account_session_unauthorized');
      return result;
    } catch (error) { await db.query('ROLLBACK').catch(() => {}); throw error; }
    finally { db.release(); }
  }

  private async latest(db: PoolClient, personId: string) {
    return (await db.query<RequestRow>(`SELECT id,person_id,status,requested_at,closed_at FROM account_deletion_requests
      WHERE person_id=$1 ORDER BY requested_at DESC, id DESC LIMIT 1`, [personId])).rows[0];
  }

  async status(personId: string, actor: AuthenticatedSubject) {
    return this.inTransaction(personId, actor, 'share', async db => {
      const row = await this.latest(db, personId);
      return { contract: accountDeletionContract, dueDays: deletionDueDays, request: row ? view(row) : null };
    });
  }

  /** Body `{ "confirm": true }`. A repeat while a request is open returns it unchanged. */
  async request(personId: string, actor: AuthenticatedSubject, input: unknown) {
    if (!record(input) || Object.keys(input).length !== 1 || input.confirm !== true) return fail(400, 'invalid_deletion_request');
    return this.inTransaction(personId, actor, 'update', async db => {
      const current = await this.latest(db, personId);
      if (current?.status === 'requested') return { contract: accountDeletionContract, dueDays: deletionDueDays, request: view(current), changed: false };
      const row = (await db.query<RequestRow>(`INSERT INTO account_deletion_requests(id,person_id,status) VALUES($1,$2,'requested')
        RETURNING id,person_id,status,requested_at,closed_at`, [randomUUID(), personId])).rows[0]!;
      return { contract: accountDeletionContract, dueDays: deletionDueDays, request: view(row), changed: true };
    });
  }

  /** Body `{ "requestId": "<uuid>" }`: cancels that request if it is still open. */
  async cancel(personId: string, actor: AuthenticatedSubject, input: unknown) {
    if (!record(input) || Object.keys(input).length !== 1 || !validId(input.requestId)) return fail(400, 'invalid_deletion_request');
    const requestId = (input.requestId as string).toLowerCase();
    return this.inTransaction(personId, actor, 'update', async db => {
      const row = (await db.query<RequestRow>(`SELECT id,person_id,status,requested_at,closed_at FROM account_deletion_requests
        WHERE id=$1 AND person_id=$2 FOR UPDATE`, [requestId, personId])).rows[0];
      if (!row) return fail(404, 'deletion_request_not_found');
      if (row.status === 'cancelled') return { contract: accountDeletionContract, dueDays: deletionDueDays, request: view(row), changed: false };
      if (row.status !== 'requested') return fail(409, 'deletion_request_closed');
      const updated = (await db.query<RequestRow>(`UPDATE account_deletion_requests SET status='cancelled',closed_at=clock_timestamp()
        WHERE id=$1 RETURNING id,person_id,status,requested_at,closed_at`, [requestId])).rows[0]!;
      return { contract: accountDeletionContract, dueDays: deletionDueDays, request: view(updated), changed: true };
    });
  }
}

interface QueueRow extends RequestRow {
  person_status: string; protected_operator: boolean; organization_count: number; owned_organization_count: number; application_count: number;
  closed_by: string | null; reference: string | null;
}

/**
 * DAT-001. The operator's side: every operator may read the queue; an identity
 * operator completes or declines a request. Completing suspends the person and
 * ends their recorded app sessions, exactly like a person suspension, in the
 * same transaction. The sign-in account is removed separately in the private
 * sign-in console (docs/runbooks/account-deletion.md).
 */
export class AdminDeletionRequestsStore {
  constructor(private readonly pool: Pool, private readonly operators: OperatorStore) {}

  async list(actor: string, query: unknown, auth?: AuthenticatedSubject) {
    const q = record(query) ? query : {};
    if (Object.keys(q).some(key => key !== 'status' && key !== 'after')) return fail(400, 'invalid_deletion_query');
    const status = q.status === undefined ? 'requested' : q.status;
    if (status !== 'requested' && status !== 'closed') return fail(400, 'invalid_deletion_query');
    let after: { at: string; id: string } | null = null;
    if (q.after !== undefined) {
      const [at, id] = typeof q.after === 'string' ? q.after.split('_') : [];
      if (!at || !id || !validId(id) || !Number.isFinite(Date.parse(at)) || !/^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(at)) return fail(400, 'invalid_deletion_query');
      after = { at, id: id.toLowerCase() };
    }
    await this.operators.require(actor, 'read');
    return this.operators.read(actor, async db => {
      const canManage = (await db.query(`SELECT 1 FROM platform_operator_roles WHERE person_id=$1 AND role='identity_operator' AND ${currentOperatorRole()}`, [actor])).rowCount === 1;
      // Open requests oldest first (the queue); closed ones newest first (history).
      const open = status === 'requested';
      const rows = (await db.query<QueueRow>(`SELECT r.id,r.person_id,r.status,r.requested_at,r.closed_at,r.closed_by,r.reference,p.status AS person_status,
          EXISTS(SELECT 1 FROM platform_operator_roles o WHERE o.person_id=r.person_id AND ${currentOperatorRole('o')}) AS protected_operator,
          (SELECT count(*)::int FROM organization_memberships m WHERE m.person_id=r.person_id AND m.status='active') AS organization_count,
          (SELECT count(*)::int FROM organization_memberships m WHERE m.person_id=r.person_id AND m.status='active' AND m.role='owner') AS owned_organization_count,
          (SELECT count(*)::int FROM applications a WHERE a.owner_person_id=r.person_id AND a.status<>'cancelled') AS application_count
        FROM account_deletion_requests r JOIN persons p ON p.id=r.person_id
        WHERE ${open ? "r.status='requested'" : "r.status<>'requested'"}
          AND ($1::timestamptz IS NULL OR ${open ? '(r.requested_at,r.id) > ($1::timestamptz,$2::uuid)' : '(r.requested_at,r.id) < ($1::timestamptz,$2::uuid)'})
        ORDER BY r.requested_at ${open ? 'ASC' : 'DESC'}, r.id ${open ? 'ASC' : 'DESC'} LIMIT $3`,
      [after?.at ?? null, after?.id ?? null, pageSize + 1])).rows;
      const page = rows.slice(0, pageSize), last = page.at(-1);
      return { contract: adminDeletionRequestsContract, status, canManage, dueDays: deletionDueDays,
        requests: page.map(row => ({ ...view(row), personId: row.person_id, personStatus: row.person_status,
          protectedOperator: row.protected_operator, organizationCount: row.organization_count,
          ownedOrganizationCount: row.owned_organization_count, applicationCount: row.application_count,
          closedBy: row.closed_by, reference: row.reference })),
        nextCursor: rows.length > pageSize && last ? `${last.requested_at.toISOString()}_${last.id}` : null };
    }, auth);
  }

  /** Body `{ "decision": "completed" | "declined", "reference": "<ticket>" }`. */
  async decide(actor: string, requestId: string, input: unknown, auth?: AuthenticatedSubject) {
    await this.operators.require(actor, 'people');
    if (!validId(requestId)) return fail(404, 'deletion_request_not_found');
    if (!record(input) || Object.keys(input).length !== 2 || (input.decision !== 'completed' && input.decision !== 'declined') ||
        !validOperatorReference(input.reference)) return fail(400, 'invalid_deletion_decision');
    const decision = input.decision as 'completed' | 'declined', reference = input.reference as string;
    const db = await this.pool.connect();
    try {
      await db.query('BEGIN');
      await db.query("SET LOCAL statement_timeout = '5000ms'");
      await lockOperatorClientAuthentication(db, auth);
      const request = (await db.query<RequestRow & { closed_by: string | null; reference: string | null }>(`SELECT id,person_id,status,requested_at,closed_at,closed_by,reference
        FROM account_deletion_requests WHERE id=$1`, [requestId.toLowerCase()])).rows[0];
      if (!request) return fail(404, 'deletion_request_not_found');
      if (request.person_id === actor.toLowerCase()) return fail(403, 'self_deletion_decision_forbidden');
      // Lock both people in a fixed order, as person-controls does.
      const people = (await db.query<{ id: string; status: string }>(`SELECT id,status FROM persons WHERE id=ANY($1::uuid[]) ORDER BY id FOR UPDATE`,
        [[actor, request.person_id]])).rows;
      if (people.find(person => person.id === actor.toLowerCase())?.status !== 'active') return fail(403, 'operator_access_denied');
      const grant = await db.query(`SELECT 1 FROM platform_operator_roles WHERE person_id=$1 AND role='identity_operator' AND ${currentOperatorRole()} FOR SHARE`, [actor]);
      if (!grant.rowCount) return fail(403, 'operator_access_denied');
      await currentOperatorAuthentication(db, actor, auth);
      const locked = (await db.query<RequestRow & { closed_by: string | null; reference: string | null }>(`SELECT id,person_id,status,requested_at,closed_at,closed_by,reference
        FROM account_deletion_requests WHERE id=$1 FOR UPDATE`, [request.id])).rows[0]!;
      if (locked.status === decision && locked.closed_by === actor.toLowerCase() && locked.reference === reference) {
        await db.query('COMMIT');
        return { contract: adminDeletionRequestsContract, request: { ...view(locked), personId: locked.person_id }, changed: false };
      }
      if (locked.status !== 'requested') return fail(409, 'deletion_request_closed');
      if (decision === 'completed') {
        const protectedTarget = await db.query(`SELECT 1 FROM platform_operator_roles WHERE person_id=$1 AND ${currentOperatorRole()} FOR SHARE`, [locked.person_id]);
        if (protectedTarget.rowCount) return fail(409, 'protected_operator_person');
        const target = people.find(person => person.id === locked.person_id)!;
        if (target.status !== 'suspended') {
          await db.query(`UPDATE persons SET status='suspended',status_version=status_version+1,
            session_not_before=GREATEST(session_not_before, floor(extract(epoch FROM clock_timestamp()))::bigint+1),
            status_change_reference=$2,status_changed_by=$3,updated_at=now() WHERE id=$1`, [locked.person_id, reference, actor]);
          await db.query(`INSERT INTO operator_audit_events(actor_person_id,action,target_type,target_id,reference)
            VALUES($1,'person.suspended','person',$2,$3)`, [actor, locked.person_id, reference]);
        }
        await db.query('DELETE FROM peer_session_receipts WHERE person_id=$1', [locked.person_id]);
      }
      const updated = (await db.query<RequestRow>(`UPDATE account_deletion_requests SET status=$2,closed_at=clock_timestamp(),closed_by=$3,reference=$4
        WHERE id=$1 RETURNING id,person_id,status,requested_at,closed_at`, [locked.id, decision, actor, reference])).rows[0]!;
      await db.query(`INSERT INTO operator_audit_events(actor_person_id,action,target_type,target_id,reference)
        VALUES($1,$2,'deletion_request',$3,$4)`, [actor, `account.deletion_${decision}`, locked.id, reference]);
      await currentOperatorAuthentication(db, actor, auth);
      await db.query('COMMIT');
      return { contract: adminDeletionRequestsContract, request: { ...view(updated), personId: updated.person_id }, changed: true };
    } catch (error) { await db.query('ROLLBACK').catch(() => {}); throw error; }
    finally { db.release(); }
  }
}
