import { createHash, randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { AuthenticatedSubject } from './auth.js';
import { currentOperatorAuthentication, lockOperatorClientAuthentication } from './operator-authentication.js';
import { currentOperatorRole } from './operator-role-status.js';
import { governanceRoles, OperatorError, OperatorStore, validOperatorReference, type OperatorRole } from './operators.js';
import { validId } from './organizations.js';

/**
 * ROL-002. A high-risk action is done by two operators: the first asks, and
 * the second makes the same change, which completes it. There is no separate
 * "execute" step, so the second person passes every check the action has.
 *
 * The rule applies only while somebody else could be that second person. With
 * one operator it is off, so a lone owner is never locked out. The protected
 * CLI (manage-operator) does not use it and remains the way out.
 */
export const operatorApprovalsContract = 'accesslobby.operator-approvals.v0.1' as const;
export const approvalDays = 7;
const fail = (status: number, code: string): never => { throw new OperatorError(status, code); };

export type ActionKind = 'role_change' | 'account_deletion';
export interface HighRiskAction {
  kind: ActionKind;
  /** What is acted on. One waiting request per key. */
  key: string;
  /** Everything that must be identical for both operators. */
  exact: unknown[];
  /** Shown in the queue. IDs and role names only. */
  details: Record<string, string | null>;
  /** Holding any one of these lets a person do the action. */
  roles: readonly OperatorRole[];
  /** The person acted on, who can never be the second person. */
  subject: string;
}
interface RequestRow { id: string; kind: ActionKind; action_key: string; fingerprint: string; details: Record<string, string | null>;
  requested_by: string; reference: string; requested_at: Date; expires_at: Date }
const columns = 'id,kind,action_key,fingerprint,details,requested_by,reference,requested_at,expires_at';
const fingerprintOf = (action: HighRiskAction) => createHash('sha256').update(JSON.stringify(['accesslobby.operator-action.v1', action.kind, action.key, ...action.exact])).digest('hex');
const view = (row: RequestRow) => ({ id: row.id, requestedBy: row.requested_by, requestedAt: row.requested_at.toISOString(),
  expiresAt: row.expires_at.toISOString(), reference: row.reference });

const holders = async (db: PoolClient, roles: readonly OperatorRole[], except: string[]) => (await db.query<{ count: number }>(
  `SELECT count(DISTINCT r.person_id)::int AS count FROM platform_operator_roles r JOIN persons p ON p.id=r.person_id
    WHERE r.role=ANY($1::text[]) AND r.person_id<>ALL($2::uuid[]) AND p.status='active' AND ${currentOperatorRole('r')}`, [roles, except])).rows[0]!.count;
const waitingRequest = async (db: PoolClient, key: string, lock = '') => (await db.query<RequestRow>(
  `SELECT ${columns} FROM operator_action_requests WHERE action_key=$1 AND status='waiting' AND expires_at>clock_timestamp() ${lock}`, [key])).rows[0];
const close = (db: PoolClient, id: string, status: string, by: string | null) => db.query(
  `UPDATE operator_action_requests SET status=$2,closed_by=$3,closed_at=clock_timestamp() WHERE id=$1`, [id, status, by]);
const audit = (db: PoolClient, actor: string, event: string, id: string, reference: string) => db.query(
  `INSERT INTO operator_audit_events(actor_person_id,action,target_type,target_id,reference) VALUES($1,$2,'operator_approval',$3,$4)`,
  [actor, `operator.approval.${event}`, id, reference]);
/** A request counts only while the person who made it could still do the action. */
const stillAuthorized = async (db: PoolClient, action: HighRiskAction, person: string) => (await db.query(
  `SELECT 1 FROM platform_operator_roles r JOIN persons p ON p.id=r.person_id
    WHERE r.person_id=$1 AND r.role=ANY($2::text[]) AND p.status='active' AND ${currentOperatorRole('r')}`, [person, action.roles])).rowCount! > 0;

/** What a person about to do each of these should be told, by action key.
 * All actions need the same roles. Two reads however many there are. */
export async function secondPersonViews(db: PoolClient, actions: HighRiskAction[], actor: string) {
  const views = new Map<string, { required: boolean; waiting: (ReturnType<typeof view> & { yours: boolean; same: boolean }) | null }>();
  if (!actions.length) return views;
  const roles = actions[0]!.roles, me = actor.toLowerCase();
  const able = (await db.query<{ person_id: string }>(`SELECT DISTINCT r.person_id FROM platform_operator_roles r JOIN persons p ON p.id=r.person_id
    WHERE r.role=ANY($1::text[]) AND p.status='active' AND ${currentOperatorRole('r')}`, [roles])).rows.map(row => row.person_id);
  const rows = (await db.query<RequestRow>(`SELECT ${columns} FROM operator_action_requests
    WHERE action_key=ANY($1::text[]) AND status='waiting' AND expires_at>clock_timestamp()`, [actions.map(action => action.key)])).rows;
  for (const action of actions) {
    const row = rows.find(item => item.action_key === action.key);
    views.set(action.key, { required: able.some(id => id !== me && id !== action.subject),
      waiting: row && able.includes(row.requested_by) ? { ...view(row), yours: row.requested_by === me, same: row.fingerprint === fingerprintOf(action) } : null });
  }
  return views;
}

/**
 * Call inside the action's transaction, after its own locks and checks and
 * before its first write. 'go' means do it now. Otherwise the request is
 * recorded, nothing else may be written, and the caller commits.
 */
export async function secondPerson(db: PoolClient, action: HighRiskAction, actor: string, reference: string) {
  const me = actor.toLowerCase(), fingerprint = fingerprintOf(action);
  // Serializes two operators asking at the same moment, when there is no row to lock yet.
  await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`operator-action:${action.key}`]);
  const row = await waitingRequest(db, action.key, 'FOR UPDATE');
  if (row && row.requested_by !== me && row.fingerprint === fingerprint && await stillAuthorized(db, action, row.requested_by)) {
    await close(db, row.id, 'approved', me);
    await audit(db, me, 'approved', row.id, reference);
    return { go: true as const, waiting: undefined };
  }
  if (await holders(db, action.roles, [me, action.subject]) === 0) {
    if (row) await close(db, row.id, 'not_needed', me);
    return { go: true as const, waiting: undefined };
  }
  if (row && row.requested_by === me && row.fingerprint === fingerprint) return { go: false as const, waiting: view(row) };
  // A different change to the same thing starts over: nobody approves what they did not see.
  if (row) { await close(db, row.id, 'replaced', me); await audit(db, me, 'replaced', row.id, reference); }
  await db.query(`UPDATE operator_action_requests SET status='expired',closed_at=expires_at WHERE action_key=$1 AND status='waiting'`, [action.key]);
  const created = (await db.query<RequestRow>(`INSERT INTO operator_action_requests(id,kind,action_key,fingerprint,details,requested_by,reference,expires_at)
    VALUES($1,$2,$3,$4,$5,$6,$7,clock_timestamp()+make_interval(days=>$8)) RETURNING ${columns}`,
  [randomUUID(), action.kind, action.key, fingerprint, JSON.stringify(action.details), me, reference, approvalDays])).rows[0]!;
  await audit(db, me, 'requested', created.id, reference);
  return { go: false as const, waiting: view(created) };
}

/** Which roles let someone turn down a waiting request, from what it asks for. */
const approvalRoles = (row: Pick<RequestRow, 'kind' | 'details'>): readonly OperatorRole[] => row.kind === 'account_deletion' ? ['identity_operator']
  : (governanceRoles as readonly string[]).includes(row.details.role ?? '') ? ['platform_owner'] : governanceRoles;

/** The queue every operator may read, and the way to turn a request down. */
export class OperatorApprovalStore {
  constructor(private readonly pool: Pool, private readonly operators: OperatorStore) {}

  async list(actor: string, auth?: AuthenticatedSubject) {
    await this.operators.require(actor, 'read');
    return this.operators.read(actor, async db => {
      const mine = (await db.query<{ role: OperatorRole }>(`SELECT role FROM platform_operator_roles WHERE person_id=$1 AND ${currentOperatorRole()}`, [actor])).rows.map(row => row.role);
      // A deletion the person cancelled, or that was closed, no longer waits for anyone.
      const rows = (await db.query<RequestRow>(`SELECT ${columns} FROM operator_action_requests a WHERE status='waiting' AND expires_at>clock_timestamp()
        AND (kind<>'account_deletion' OR EXISTS(SELECT 1 FROM account_deletion_requests d WHERE d.id::text=a.details->>'requestId' AND d.status='requested'))
        ORDER BY requested_at,id LIMIT 101`)).rows;
      return { contract: operatorApprovalsContract, approvalDays, truncated: rows.length > 100,
        requests: rows.slice(0, 100).map(row => ({ ...view(row), kind: row.kind, details: row.details, yours: row.requested_by === actor.toLowerCase(),
          canClose: row.requested_by === actor.toLowerCase() || approvalRoles(row).some(role => mine.includes(role)) })) };
    }, auth);
  }

  /** Body `{ reference }`. The person who asked withdraws; anyone who holds a role for this kind of action declines. */
  async close(actor: string, id: string, input: unknown, auth?: AuthenticatedSubject) {
    await this.operators.require(actor, 'read');
    if (!validId(id)) return fail(404, 'approval_not_found');
    const body = input as { reference?: unknown } | null;
    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length !== 1 || !validOperatorReference(body.reference)) return fail(400, 'invalid_approval_change');
    const db = await this.pool.connect(), me = actor.toLowerCase();
    try {
      await db.query('BEGIN');
      await db.query("SET LOCAL statement_timeout = '5000ms'");
      await lockOperatorClientAuthentication(db, auth);
      const person = (await db.query<{ status: string }>('SELECT status FROM persons WHERE id=$1 FOR SHARE', [me])).rows[0];
      if (person?.status !== 'active') return fail(403, 'operator_access_denied');
      const mine = (await db.query<{ role: OperatorRole }>(`SELECT role FROM platform_operator_roles WHERE person_id=$1 AND ${currentOperatorRole()} FOR SHARE`, [me])).rows.map(row => row.role);
      await currentOperatorAuthentication(db, me, auth);
      const row = (await db.query<RequestRow & { open: boolean }>(`SELECT ${columns},(status='waiting' AND expires_at>clock_timestamp()) AS open
        FROM operator_action_requests WHERE id=$1 FOR UPDATE`, [id.toLowerCase()])).rows[0];
      if (!row) return fail(404, 'approval_not_found');
      const yours = row.requested_by === me;
      if (!mine.length || (!yours && !approvalRoles(row).some(role => mine.includes(role)))) return fail(403, 'operator_access_denied');
      if (!row.open) return fail(409, 'approval_closed');
      const status = yours ? 'withdrawn' as const : 'declined' as const;
      await close(db, row.id, status, me);
      await audit(db, me, status, row.id, body.reference);
      await currentOperatorAuthentication(db, me, auth);
      await db.query('COMMIT');
      return { contract: operatorApprovalsContract, id: row.id, status };
    } catch (error) { await db.query('ROLLBACK'); throw error; }
    finally { db.release(); }
  }
}
