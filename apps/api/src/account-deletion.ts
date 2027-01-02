import { randomUUID } from 'node:crypto';
import { currentOperatorRole } from './operator-role-status.js';
import type { Pool, PoolClient } from 'pg';
import type { AuthenticatedSubject } from './auth.js';
import { AccountSessionsStore } from './account-sessions.js';
import { currentOperatorAuthentication, lockOperatorClientAuthentication } from './operator-authentication.js';
import { OperatorError, OperatorStore, validOperatorReference } from './operators.js';
import { validId } from './organizations.js';
import { secondPerson, secondPersonViews, type HighRiskAction } from './second-person.js';

export const accountDeletionContract = 'accesslobby.account-deletion.v0.1' as const;
export const adminDeletionRequestsContract = 'accesslobby.admin-deletion-requests.v0.1' as const;
/** The promise shown to the person: an operator completes the request within this many days. */
export const deletionDueDays = 30;
const pageSize = 25;
const fail = (status: number, code: string): never => { throw new OperatorError(status, code); };
const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);

type Status = 'requested' | 'cancelled' | 'completed' | 'declined';
/** ROL-002. Completing cannot be undone, so it takes two identity operators when there are two. */
const completion = (row: { id: string; person_id: string }): HighRiskAction => ({ kind: 'account_deletion', key: `deletion:${row.id}`, exact: ['completed'],
  subject: row.person_id, details: { requestId: row.id, personId: row.person_id }, roles: ['identity_operator'] });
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

interface BindingRow { issuer: string; subject: string; confirmedAt: string | null; confirmation: string | null }
interface FulfilmentColumns { fulfilment_state: FulfilmentState | null; verified_at: Date | null; bindings: BindingRow[] | null; unbound_link: boolean }
interface QueueRow extends RequestRow, FulfilmentColumns {
  person_status: string; protected_operator: boolean; organization_count: number; owned_organization_count: number; application_count: number;
  closed_by: string | null; reference: string | null;
}

/**
 * DAT-002 (audit EX04). Whether the sign-in account was actually removed,
 * kept apart from the DAT-001 decision. `review_required` is also shown when
 * the person has a sign-in link that was not captured, so a changed mapping
 * can never read as verified.
 */
export type FulfilmentState = 'iam_pending' | 'review_required' | 'verified' | 'legacy_unknown';
const bindingLimit = 20;
const fulfilmentColumns = (alias: string) => `f.state AS fulfilment_state, f.verified_at,
  (SELECT json_agg(json_build_object('issuer',b.issuer,'subject',b.subject,'confirmedAt',b.confirmed_at,'confirmation',b.confirmation)
     ORDER BY b.issuer,b.subject) FROM (SELECT * FROM account_deletion_bindings x WHERE x.request_id=${alias}.id
     ORDER BY x.issuer,x.subject LIMIT ${bindingLimit}) b) AS bindings,
  EXISTS(SELECT 1 FROM iam_subject_links l WHERE l.person_id=${alias}.person_id AND NOT EXISTS(SELECT 1 FROM account_deletion_bindings b
    WHERE b.request_id=${alias}.id AND b.issuer=l.issuer AND b.subject=l.subject)) AS unbound_link`;
function fulfilmentView(row: RequestRow & FulfilmentColumns) {
  if (row.status !== 'completed') return null;
  const stored = row.fulfilment_state ?? 'legacy_unknown';
  const state: FulfilmentState = stored === 'iam_pending' && row.unbound_link ? 'review_required' : stored;
  const bindings = (row.bindings ?? []).map(item => ({ issuer: item.issuer, subject: item.subject,
    confirmedAt: item.confirmedAt ? new Date(item.confirmedAt).toISOString() : null, confirmation: item.confirmation }));
  return { state, verifiedAt: row.verified_at?.toISOString() ?? null, unboundLink: row.unbound_link, bindings };
}
const linkPart = (value: unknown): value is string => typeof value === 'string' && value.length >= 1 && value.length <= 255 && !/[\u0000-\u001f]/.test(value);

/** Suspends the person and ends every app session. */
export async function suspendForDeletion(db: PoolClient, personId: string, status: string, actor: string, reference: string) {
  if (status !== 'suspended') {
    await db.query(`UPDATE persons SET status='suspended',status_version=status_version+1,
      session_not_before=GREATEST(session_not_before, floor(extract(epoch FROM clock_timestamp()))::bigint+1),
      status_change_reference=$2,status_changed_by=$3,updated_at=now() WHERE id=$1`, [personId, reference, actor]);
    await db.query(`INSERT INTO operator_audit_events(actor_person_id,action,target_type,target_id,reference)
      VALUES($1,'person.suspended','person',$2,$3)`, [actor, personId, reference]);
  }
  await db.query('DELETE FROM peer_session_receipts WHERE person_id=$1', [personId]);
  // DIR-003: a closed account keeps no list of favourite apps.
  await db.query('DELETE FROM person_favourite_applications WHERE person_id=$1', [personId]);
  // ENT-001: nor questions to apps, with the name typed there.
  await db.query('DELETE FROM application_entry_requests WHERE person_id=$1', [personId]);
  // NAM-001: nor a name shown to an organization.
  await db.query('DELETE FROM organization_member_names WHERE person_id=$1', [personId]);
  // PPL-001: nor the fingerprint of their email address.
  await db.query('DELETE FROM person_email_lookups WHERE person_id=$1', [personId]);
  // NOTE-002: nor the address they wanted emails about their apps at.
  await db.query('DELETE FROM application_request_emails WHERE person_id=$1', [personId]);
  // OWN-007: nor the address for reminders about an organization they own.
  await db.query('DELETE FROM organization_owner_addresses WHERE person_id=$1', [personId]);
  await db.query('DELETE FROM organization_owner_reminders WHERE person_id=$1', [personId]);
  // NAM-002: the copy of the account's name.
  await db.query('DELETE FROM person_names WHERE person_id=$1', [personId]);
  // VER-001: nor the results of identity checks.
  await db.query('DELETE FROM verification_results WHERE person_id=$1', [personId]);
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
    if (status !== 'requested' && status !== 'closed' && status !== 'unverified') return fail(400, 'invalid_deletion_query');
    let after: { at: string; id: string } | null = null;
    if (q.after !== undefined) {
      const [at, id] = typeof q.after === 'string' ? q.after.split('_') : [];
      if (!at || !id || !validId(id) || !Number.isFinite(Date.parse(at)) || !/^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(at)) return fail(400, 'invalid_deletion_query');
      after = { at, id: id.toLowerCase() };
    }
    await this.operators.require(actor, 'read');
    return this.operators.read(actor, async db => {
      const canManage = (await db.query(`SELECT 1 FROM platform_operator_roles WHERE person_id=$1 AND role='identity_operator' AND ${currentOperatorRole()}`, [actor])).rowCount === 1;
      // Open requests and unverified removals oldest first (queues); closed ones newest first (history).
      const open = status !== 'closed';
      const filter = status === 'requested' ? "r.status='requested'" : status === 'closed' ? "r.status<>'requested'"
        : "r.status='completed' AND (f.state IS NULL OR f.state<>'verified')";
      const rows = (await db.query<QueueRow>(`SELECT r.id,r.person_id,r.status,r.requested_at,r.closed_at,r.closed_by,r.reference,p.status AS person_status,
          EXISTS(SELECT 1 FROM platform_operator_roles o WHERE o.person_id=r.person_id AND ${currentOperatorRole('o')}) AS protected_operator,
          (SELECT count(*)::int FROM organization_memberships m WHERE m.person_id=r.person_id AND m.status='active') AS organization_count,
          (SELECT count(*)::int FROM organization_memberships m WHERE m.person_id=r.person_id AND m.status='active' AND m.role='owner') AS owned_organization_count,
          (SELECT count(*)::int FROM applications a WHERE a.owner_person_id=r.person_id AND a.status<>'cancelled') AS application_count,
          ${fulfilmentColumns('r')}
        FROM account_deletion_requests r JOIN persons p ON p.id=r.person_id LEFT JOIN account_deletion_fulfilments f ON f.request_id=r.id
        WHERE ${filter}
          AND ($1::timestamptz IS NULL OR ${open ? '(r.requested_at,r.id) > ($1::timestamptz,$2::uuid)' : '(r.requested_at,r.id) < ($1::timestamptz,$2::uuid)'})
        ORDER BY r.requested_at ${open ? 'ASC' : 'DESC'}, r.id ${open ? 'ASC' : 'DESC'} LIMIT $3`,
      [after?.at ?? null, after?.id ?? null, pageSize + 1])).rows;
      const page = rows.slice(0, pageSize), last = page.at(-1);
      const second = await secondPersonViews(db, status === 'requested' && canManage ? page.map(completion) : [], actor);
      return { contract: adminDeletionRequestsContract, status, canManage, dueDays: deletionDueDays,
        requests: page.map(row => ({ ...view(row), personId: row.person_id, personStatus: row.person_status,
          protectedOperator: row.protected_operator, organizationCount: row.organization_count,
          ownedOrganizationCount: row.owned_organization_count, applicationCount: row.application_count,
          closedBy: row.closed_by, reference: row.reference, fulfilment: fulfilmentView(row), secondPerson: second.get(completion(row).key) ?? null })),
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
      let waiting: Awaited<ReturnType<typeof secondPerson>>['waiting'];
      if (decision === 'completed') {
        const protectedTarget = await db.query(`SELECT 1 FROM platform_operator_roles WHERE person_id=$1 AND ${currentOperatorRole()} FOR SHARE`, [locked.person_id]);
        if (protectedTarget.rowCount) return fail(409, 'protected_operator_person');
        // Rechecked at commit (audit EX04): no organization with other members
        // may be left without an owner, unless an operator suspended it.
        const soleOwner = await db.query(`SELECT 1 FROM organization_memberships m JOIN organizations o ON o.id=m.organization_id
          WHERE m.person_id=$1 AND m.status='active' AND m.role='owner' AND organization_takes_people(o.id)
            AND NOT EXISTS(SELECT 1 FROM organization_memberships x WHERE x.organization_id=m.organization_id AND x.person_id<>m.person_id
              AND x.status='active' AND x.role='owner')
            AND EXISTS(SELECT 1 FROM organization_memberships y WHERE y.organization_id=m.organization_id AND y.person_id<>m.person_id
              AND y.status='active') LIMIT 1`, [locked.person_id]);
        if (soleOwner.rowCount) return fail(409, 'deletion_sole_owner');
        waiting = (await secondPerson(db, completion(locked), actor, reference)).waiting;
        if (!waiting) await suspendForDeletion(db, locked.person_id, people.find(person => person.id === locked.person_id)!.status, actor, reference);
      }
      // Waiting for the second operator leaves the request open. Every outcome
      // ends the same way: the operator's sign-in is checked again, then commit.
      const result = waiting ? locked : await this.closeRequest(db, locked.id, decision, actor, reference);
      await currentOperatorAuthentication(db, actor, auth);
      await db.query('COMMIT');
      return { contract: adminDeletionRequestsContract, request: { ...view(result), personId: result.person_id }, changed: !waiting, ...(waiting ? { waiting } : {}) };
    } catch (error) { await db.query('ROLLBACK').catch(() => {}); throw error; }
    finally { db.release(); }
  }

  private async closeRequest(db: PoolClient, id: string, decision: 'completed' | 'declined', actor: string, reference: string) {
    const updated = (await db.query<RequestRow>(`UPDATE account_deletion_requests SET status=$2,closed_at=clock_timestamp(),closed_by=$3,reference=$4
      WHERE id=$1 RETURNING id,person_id,status,requested_at,closed_at`, [id, decision, actor, reference])).rows[0]!;
    await db.query(`INSERT INTO operator_audit_events(actor_person_id,action,target_type,target_id,reference)
      VALUES($1,$2,'deletion_request',$3,$4)`, [actor, `account.deletion_${decision}`, id, reference]);
    return updated;
  }

  /**
   * DAT-002. Body `{ "issuer", "subject", "confirmation" }` confirms that one
   * captured sign-in binding was removed in the private sign-in console, with
   * the reference of that removal. Body `{ "capture": true, "reference" }`
   * captures the person's current sign-in links (for a request completed
   * before this check, or after a link changed). The fulfilment is verified
   * only when every binding is confirmed and no link is left outside them.
   */
  async fulfil(actor: string, requestId: string, input: unknown, auth?: AuthenticatedSubject) {
    await this.operators.require(actor, 'people');
    if (!validId(requestId)) return fail(404, 'deletion_request_not_found');
    const keys = record(input) ? Object.keys(input).sort().join(',') : '';
    const fields = (record(input) ? input : {}) as Record<string, unknown>;
    const confirm = keys === 'confirmation,issuer,subject' && linkPart(fields.issuer) && linkPart(fields.subject) &&
      validOperatorReference(fields.confirmation);
    const capture = keys === 'capture,reference' && fields.capture === true && validOperatorReference(fields.reference);
    if (!confirm && !capture) return fail(400, 'invalid_deletion_fulfilment');
    const body = input as Record<string, string>;
    const db = await this.pool.connect();
    try {
      await db.query('BEGIN');
      await db.query("SET LOCAL statement_timeout = '5000ms'");
      await lockOperatorClientAuthentication(db, auth);
      const request = (await db.query<RequestRow>(`SELECT id,person_id,status,requested_at,closed_at FROM account_deletion_requests WHERE id=$1`,
        [requestId.toLowerCase()])).rows[0];
      if (!request) return fail(404, 'deletion_request_not_found');
      if (request.person_id === actor.toLowerCase()) return fail(403, 'self_deletion_decision_forbidden');
      const people = (await db.query<{ id: string; status: string }>(`SELECT id,status FROM persons WHERE id=ANY($1::uuid[]) ORDER BY id FOR UPDATE`,
        [[actor, request.person_id]])).rows;
      if (people.find(person => person.id === actor.toLowerCase())?.status !== 'active') return fail(403, 'operator_access_denied');
      const grant = await db.query(`SELECT 1 FROM platform_operator_roles WHERE person_id=$1 AND role='identity_operator' AND ${currentOperatorRole()} FOR SHARE`, [actor]);
      if (!grant.rowCount) return fail(403, 'operator_access_denied');
      await currentOperatorAuthentication(db, actor, auth);
      if (request.status !== 'completed') return fail(409, 'deletion_request_not_completed');
      const fulfilment = (await db.query<{ state: FulfilmentState }>(`SELECT state FROM account_deletion_fulfilments WHERE request_id=$1 FOR UPDATE`,
        [request.id])).rows[0];
      if (!fulfilment) return fail(409, 'deletion_fulfilment_unknown');
      let changed = false;
      if (confirm) {
        if (fulfilment.state === 'legacy_unknown') return fail(409, 'deletion_fulfilment_unknown');
        const binding = (await db.query<{ confirmation: string | null }>(`SELECT confirmation FROM account_deletion_bindings
          WHERE request_id=$1 AND issuer=$2 AND subject=$3 FOR UPDATE`, [request.id, body.issuer, body.subject])).rows[0];
        if (!binding) return fail(404, 'deletion_binding_not_found');
        if (binding.confirmation !== null && binding.confirmation !== body.confirmation) return fail(409, 'deletion_binding_confirmed');
        if (binding.confirmation === null) {
          await db.query(`UPDATE account_deletion_bindings SET confirmed_at=clock_timestamp(),confirmed_by=$4,confirmation=$5
            WHERE request_id=$1 AND issuer=$2 AND subject=$3`, [request.id, body.issuer, body.subject, actor, body.confirmation]);
          await db.query(`INSERT INTO operator_audit_events(actor_person_id,action,target_type,target_id,reference)
            VALUES($1,'account.deletion_binding_confirmed','deletion_request',$2,$3)`, [actor, request.id, body.confirmation]);
          changed = true;
        }
      } else {
        if (fulfilment.state === 'verified') return fail(409, 'deletion_fulfilment_verified');
        const added = await db.query(`INSERT INTO account_deletion_bindings(request_id,issuer,subject)
          SELECT $1,issuer,subject FROM iam_subject_links WHERE person_id=$2 ON CONFLICT DO NOTHING`, [request.id, request.person_id]);
        if (added.rowCount || fulfilment.state !== 'iam_pending') {
          await db.query(`INSERT INTO operator_audit_events(actor_person_id,action,target_type,target_id,reference)
            VALUES($1,'account.deletion_bindings_captured','deletion_request',$2,$3)`, [actor, request.id, body.reference]);
        }
      }
      // Recompute from the evidence, never from the request alone.
      const counts = (await db.query<{ total: number; pending: number; unbound: boolean }>(`SELECT
          (SELECT count(*)::int FROM account_deletion_bindings WHERE request_id=$1) AS total,
          (SELECT count(*)::int FROM account_deletion_bindings WHERE request_id=$1 AND confirmed_at IS NULL) AS pending,
          EXISTS(SELECT 1 FROM iam_subject_links l WHERE l.person_id=$2 AND NOT EXISTS(SELECT 1 FROM account_deletion_bindings b
            WHERE b.request_id=$1 AND b.issuer=l.issuer AND b.subject=l.subject)) AS unbound`, [request.id, request.person_id])).rows[0]!;
      const next: FulfilmentState = fulfilment.state === 'verified' ? 'verified'
        : counts.total === 0 || counts.unbound ? 'review_required'
        : fulfilment.state === 'legacy_unknown' && !capture ? 'legacy_unknown'
        : counts.pending === 0 ? 'verified' : 'iam_pending';
      if (next !== fulfilment.state) {
        await db.query(`UPDATE account_deletion_fulfilments SET state=$2,updated_at=clock_timestamp(),
          verified_at=CASE WHEN $2='verified' THEN clock_timestamp() END WHERE request_id=$1`, [request.id, next]);
        if (next === 'verified') {
          await db.query(`INSERT INTO operator_audit_events(actor_person_id,action,target_type,target_id,reference)
            VALUES($1,'account.deletion_verified','deletion_request',$2,$3)`, [actor, request.id, confirm ? body.confirmation : body.reference]);
        }
        changed = true;
      }
      const row = (await db.query<RequestRow & FulfilmentColumns>(`SELECT r.id,r.person_id,r.status,r.requested_at,r.closed_at,${fulfilmentColumns('r')}
        FROM account_deletion_requests r LEFT JOIN account_deletion_fulfilments f ON f.request_id=r.id WHERE r.id=$1`, [request.id])).rows[0]!;
      await currentOperatorAuthentication(db, actor, auth);
      await db.query('COMMIT');
      return { contract: adminDeletionRequestsContract, request: { ...view(row), personId: row.person_id }, fulfilment: fulfilmentView(row), changed };
    } catch (error) { await db.query('ROLLBACK').catch(() => {}); throw error; }
    finally { db.release(); }
  }
}
