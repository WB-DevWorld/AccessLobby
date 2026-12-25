import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { AuthenticatedSubject } from './auth.js';
import { AccountSessionsStore } from './account-sessions.js';
import { currentOperatorAuthentication, lockOperatorClientAuthentication } from './operator-authentication.js';
import { currentOperatorRole } from './operator-role-status.js';
import { OperatorError, OperatorStore, validOperatorReference } from './operators.js';
import { requirePrivilegedStepUp } from './platform-roles.js';
import { validId } from './organizations.js';

export const accountRecoveryContract = 'accesslobby.account-recovery.v0.1' as const;
export const publicRecoveryContract = 'accesslobby.public-account-recovery.v0.1' as const;
export const adminRecoveryRequestsContract = 'accesslobby.admin-recovery-requests.v0.1' as const;

/**
 * REC-001. The whole policy in one place. `approvals` and the refusal of people
 * without a key are provisional defaults until the owner chooses otherwise.
 */
export const recoveryPolicy = Object.freeze({
  /** Different identity operators who must each approve. */
  approvals: 2,
  /** Days between the notice to the old address and the first possible approval. */
  waitDays: 7,
  /** Days an unanswered request stays open; sending the notice allows `finishDays` after the wait. */
  openDays: 30,
  finishDays: 14,
  /** Requests one account can have in `openDays`. */
  requestLimit: 3,
  /** Saving or removing a key needs a sign-in this recent. */
  recentSignInSeconds: 600,
});

const pageSize = 25;
const alphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const fail = (status: number, code: string): never => { throw new OperatorError(status, code); };
const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const only = (value: unknown, keys: readonly string[]): value is Record<string, unknown> =>
  record(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

/** 160 random bits as 32 characters: 8 find the record, all 32 prove it. */
export function newRecoveryKey(): string {
  let bits = 0n;
  for (const byte of randomBytes(20)) bits = (bits << 8n) | BigInt(byte);
  let text = '';
  for (let index = 0; index < 32; index++) { text = alphabet[Number(bits & 31n)] + text; bits >>= 5n; }
  return text.match(/.{4}/g)!.join('-');
}
/** Forgives case, spaces, dashes and the letters people misread; null when it cannot be a key. */
export function normalizeRecoveryKey(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 100) return null;
  const text = value.toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
  return /^[0-9A-HJKMNP-TV-Z]{32}$/.test(text) ? text : null;
}
const keyHash = (key: string) => sha256(`accesslobby.recovery-key.v1:${key}`);
/** The address is compared, never stored: both sides hash it with the request's own ID. */
export function recoveryEmail(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const email = value.trim().toLowerCase();
  return email.length <= 254 && /^[^\s@<>"(),:;\\[\]\x00-\x1f\x7f]{1,64}@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/.test(email) ? email : null;
}
const contactDigest = (requestId: string, email: string) => sha256(JSON.stringify(['accesslobby.recovery-contact.v1', requestId, email]));
const sameHash = (left: string, right: string) => timingSafeEqual(Buffer.from(left, 'hex'), Buffer.from(right, 'hex'));

type StoredStatus = 'requested' | 'waiting' | 'approved' | 'completed' | 'cancelled' | 'declined' | 'expired';
interface RequestRow { id: string; person_id: string; key_id: string; status: StoredStatus; contact_digest: string | null;
  requested_at: Date; expires_at: Date; notified_at: Date | null; wait_ends_at: Date | null; closed_at: Date | null; closed_by: string | null; reference: string | null }
const columns = 'id,person_id,key_id,status,contact_digest,requested_at,expires_at,notified_at,wait_ends_at,closed_at,closed_by,reference';
/** An open row past its time limit is expired, whether or not anything has written that yet. */
const openRow = "r.closed_at IS NULL AND r.expires_at>clock_timestamp()";
const isExpired = (row: RequestRow) => row.closed_at === null && row.expires_at.getTime() <= Date.now();
const view = (row: RequestRow) => {
  const expired = isExpired(row);
  return { id: row.id, status: expired ? 'expired' as const : row.status, requestedAt: row.requested_at.toISOString(),
    expiresAt: row.expires_at.toISOString(), waitEndsAt: row.wait_ends_at?.toISOString() ?? null,
    closedAt: (row.closed_at ?? (expired ? row.expires_at : null))?.toISOString() ?? null };
};
const policyView = () => ({ approvals: recoveryPolicy.approvals, waitDays: recoveryPolicy.waitDays });

async function transaction<T>(pool: Pool, work: (db: PoolClient) => Promise<T>): Promise<T> {
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    await db.query("SET LOCAL statement_timeout = '5000ms'");
    const result = await work(db);
    await db.query('COMMIT');
    return result;
  } catch (error) { await db.query('ROLLBACK').catch(() => {}); throw error; }
  finally { db.release(); }
}
const openRequest = async (db: PoolClient, personId: string, lock = '') => (await db.query<RequestRow>(
  `SELECT ${columns} FROM account_recovery_requests r WHERE person_id=$1 AND ${openRow} ${lock}`, [personId])).rows[0];

/** The signed-in person's side: keep a key, see a request, stop one they did not make. */
export class AccountRecoveryStore extends AccountSessionsStore {
  constructor(private readonly recoveryPool: Pool) { super(recoveryPool); }

  private async inTransaction<T>(personId: string, actor: AuthenticatedSubject, lock: 'share' | 'update', work: (db: PoolClient) => Promise<T>) {
    const result = await transaction(this.recoveryPool, async db => {
      await this.person(db, personId, actor, lock);
      return work(db);
    });
    if (actor.expiresAt! <= Math.floor(Date.now() / 1000)) return fail(401, 'account_session_unauthorized');
    return result;
  }

  /** A token without a sign-in time cannot show that the person just signed in. */
  private recent(actor: AuthenticatedSubject) {
    const age = Math.floor(Date.now() / 1000) - (actor.authTime ?? 0);
    return Number.isSafeInteger(actor.authTime) && age <= recoveryPolicy.recentSignInSeconds;
  }

  private async state(db: PoolClient, personId: string, actor: AuthenticatedSubject) {
    const key = (await db.query<{ created_at: Date }>(`SELECT created_at FROM account_recovery_keys
      WHERE person_id=$1 AND status='active'`, [personId])).rows[0];
    const row = (await db.query<RequestRow>(`SELECT ${columns} FROM account_recovery_requests
      WHERE person_id=$1 ORDER BY requested_at DESC,id DESC LIMIT 1`, [personId])).rows[0];
    return { contract: accountRecoveryContract, policy: policyView(), recentSignIn: this.recent(actor),
      key: key ? { createdAt: key.created_at.toISOString() } : null, request: row ? view(row) : null };
  }

  /** One indexed lookup for the website's own pages, carried by /v1/me for the website only: the recovery
   * warning, and whether the account is less than a day old, so the first visit is not interrupted (REG-002). */
  async websiteNotes(personId: string): Promise<{ accountRecoveryOpen?: true; newAccount?: true }> {
    const row = (await this.recoveryPool.query<{ open: boolean; is_new: boolean }>(`SELECT p.created_at > now()-interval '1 day' AS is_new,
        EXISTS(SELECT 1 FROM account_recovery_requests r WHERE r.person_id=p.id AND ${openRow}) AS open
      FROM persons p WHERE p.id=$1`, [personId])).rows[0];
    return { ...(row?.open ? { accountRecoveryOpen: true as const } : {}), ...(row?.is_new ? { newAccount: true as const } : {}) };
  }

  async status(personId: string, actor: AuthenticatedSubject) {
    return this.inTransaction(personId, actor, 'share', db => this.state(db, personId, actor));
  }

  /** Body `{}`. The key is in this answer only; a new one replaces the old one. */
  async createKey(personId: string, actor: AuthenticatedSubject, input: unknown) {
    if (!only(input, [])) return fail(400, 'invalid_recovery_key_request');
    if (!this.recent(actor)) return fail(403, 'recent_sign_in_required');
    return this.inTransaction(personId, actor, 'update', async db => {
      // Whoever opened a request must not be able to swap the key under it.
      if (await openRequest(db, personId)) return fail(409, 'recovery_request_open');
      await db.query(`UPDATE account_recovery_keys SET status='replaced',ended_at=clock_timestamp() WHERE person_id=$1 AND status='active'`, [personId]);
      for (let attempt = 0; attempt < 3; attempt++) {
        const recoveryKey = newRecoveryKey(), key = normalizeRecoveryKey(recoveryKey)!;
        const saved = await db.query(`INSERT INTO account_recovery_keys(id,person_id,lookup,key_hash,status) VALUES($1,$2,$3,$4,'active')
          ON CONFLICT (lookup) DO NOTHING`, [randomUUID(), personId, key.slice(0, 8), keyHash(key)]);
        if (saved.rowCount) return { ...await this.state(db, personId, actor), recoveryKey };
      }
      throw new Error('Recovery key lookup collision');
    });
  }

  /** Body `{}`. */
  async removeKey(personId: string, actor: AuthenticatedSubject, input: unknown) {
    if (!only(input, [])) return fail(400, 'invalid_recovery_key_request');
    if (!this.recent(actor)) return fail(403, 'recent_sign_in_required');
    return this.inTransaction(personId, actor, 'update', async db => {
      if (await openRequest(db, personId)) return fail(409, 'recovery_request_open');
      const removed = await db.query(`UPDATE account_recovery_keys SET status='removed',ended_at=clock_timestamp() WHERE person_id=$1 AND status='active'`, [personId]);
      return { ...await this.state(db, personId, actor), changed: removed.rowCount === 1 };
    });
  }

  /** Body `{ "requestId" }`. Stops the request and ends the key that opened it: someone else may hold it. */
  async cancel(personId: string, actor: AuthenticatedSubject, input: unknown) {
    if (!only(input, ['requestId']) || !validId(input.requestId)) return fail(400, 'invalid_recovery_cancel');
    const requestId = (input.requestId as string).toLowerCase();
    return this.inTransaction(personId, actor, 'update', async db => {
      const row = (await db.query<RequestRow>(`SELECT ${columns} FROM account_recovery_requests WHERE id=$1 AND person_id=$2 FOR UPDATE`, [requestId, personId])).rows[0];
      if (!row) return fail(404, 'recovery_request_not_found');
      const changed = row.status !== 'cancelled';
      if (changed) {
        if (row.closed_at || isExpired(row)) return fail(409, 'recovery_request_closed');
        await db.query(`UPDATE account_recovery_requests SET status='cancelled',closed_at=clock_timestamp(),closed_by=$2,contact_digest=NULL WHERE id=$1`, [row.id, personId]);
        await db.query(`UPDATE account_recovery_keys SET status='revoked',ended_at=clock_timestamp() WHERE id=$1 AND status='active'`, [row.key_id]);
      }
      return { ...await this.state(db, personId, actor), changed };
    });
  }
}

/**
 * The signed-out side. The key is the only credential. A wrong, replaced or
 * removed key gives one answer that says nothing about any account; the HTTP
 * layer charges it to the failed-credential budget.
 */
export class PublicRecoveryStore {
  constructor(private readonly pool: Pool) {}

  private async key(db: PoolClient | Pool, value: unknown, lock = '') {
    const key = normalizeRecoveryKey(value);
    if (!key) return fail(401, 'recovery_key_not_accepted');
    const row = (await db.query<{ id: string; person_id: string; key_hash: string; status: string }>(
      `SELECT id,person_id,key_hash,status FROM account_recovery_keys WHERE lookup=$1 ${lock}`, [key.slice(0, 8)])).rows[0];
    if (!row || !sameHash(row.key_hash, keyHash(key))) return fail(401, 'recovery_key_not_accepted');
    return row;
  }

  private answer(row: RequestRow, changed: boolean) {
    return { contract: publicRecoveryContract, policy: policyView(), request: view(row), changed };
  }

  /** Body `{ "recoveryKey" }`: the latest request this key opened, open or closed. */
  async status(input: unknown) {
    if (!only(input, ['recoveryKey'])) return fail(400, 'invalid_recovery_request');
    const key = await this.key(this.pool, input.recoveryKey);
    const row = (await this.pool.query<RequestRow>(`SELECT ${columns} FROM account_recovery_requests WHERE key_id=$1 ORDER BY requested_at DESC,id DESC LIMIT 1`, [key.id])).rows[0];
    // An ended key that never opened a request must look like any wrong key.
    if (!row) return key.status === 'active' ? fail(404, 'recovery_request_not_found') : fail(401, 'recovery_key_not_accepted');
    return this.answer(row, false);
  }

  /** Body `{ "recoveryKey", "newEmail" }`. Repeating it while a request is open returns that request unchanged. */
  async request(input: unknown) {
    if (!only(input, ['recoveryKey', 'newEmail'])) return fail(400, 'invalid_recovery_request');
    const email = recoveryEmail(input.newEmail);
    if (!email) return fail(400, 'invalid_recovery_email');
    const found = await this.key(this.pool, input.recoveryKey);
    return transaction(this.pool, async db => {
      // Person first, then the key: the order the signed-in side uses.
      const person = (await db.query<{ status: string }>('SELECT status FROM persons WHERE id=$1 FOR UPDATE', [found.person_id])).rows[0];
      const key = await this.key(db, input.recoveryKey, 'FOR UPDATE');
      if (key.status !== 'active') return fail(401, 'recovery_key_not_accepted');
      const operator = await db.query(`SELECT 1 FROM platform_operator_roles WHERE person_id=$1 AND ${currentOperatorRole()} FOR SHARE`, [key.person_id]);
      // Operators are recovered only through the private procedure.
      if (person?.status !== 'active' || operator.rowCount) return fail(409, 'recovery_not_available');
      const open = await openRequest(db, key.person_id, 'FOR UPDATE');
      if (open) {
        // Never silently keep an older address when the person now gives another.
        if (!sameHash(open.contact_digest!, contactDigest(open.id, email))) return fail(409, 'recovery_email_differs');
        return this.answer(open, false);
      }
      await db.query(`UPDATE account_recovery_requests SET status='expired',closed_at=expires_at,contact_digest=NULL
        WHERE person_id=$1 AND closed_at IS NULL`, [key.person_id]);
      const recent = (await db.query<{ count: number }>(`SELECT count(*)::int AS count FROM account_recovery_requests
        WHERE person_id=$1 AND requested_at>clock_timestamp()-make_interval(days=>$2)`, [key.person_id, recoveryPolicy.openDays])).rows[0]!.count;
      if (recent >= recoveryPolicy.requestLimit) return fail(409, 'recovery_request_limit');
      const id = randomUUID();
      const row = (await db.query<RequestRow>(`INSERT INTO account_recovery_requests(id,person_id,key_id,status,contact_digest,expires_at)
        VALUES($1,$2,$3,'requested',$4,clock_timestamp()+make_interval(days=>$5)) RETURNING ${columns}`,
      [id, key.person_id, key.id, contactDigest(id, email), recoveryPolicy.openDays])).rows[0]!;
      return this.answer(row, true);
    });
  }
}

interface QueueRow extends RequestRow { sign_in_ids: string[]; protected_operator: boolean; person_status: string; key_created_at: Date;
  approvals: { by: string; at: string; reference: string }[] }
type Action = 'notice_sent' | 'approve' | 'complete' | 'decline';
const actionKeys: Record<Action, readonly string[]> = { notice_sent: ['action', 'reference'], approve: ['action', 'reference', 'newEmail'],
  complete: ['action', 'reference'], decline: ['action', 'reference'] };

/**
 * The operators' side. The console records and enforces order: notice, wait,
 * approvals by different people, then completion. It holds no sign-in
 * administrator credential, so the email change itself is made in the private
 * sign-in console (docs/runbooks/account-recovery.md).
 */
export class AdminRecoveryRequestsStore {
  constructor(private readonly pool: Pool, private readonly operators: OperatorStore) {}

  async list(actor: string, query: unknown, auth?: AuthenticatedSubject) {
    const q = record(query) ? query : {};
    if (Object.keys(q).some(key => key !== 'status' && key !== 'after')) return fail(400, 'invalid_recovery_query');
    const status = q.status === undefined ? 'open' : q.status;
    if ((status !== 'open' && status !== 'closed') || (q.after !== undefined && !validId(q.after))) return fail(400, 'invalid_recovery_query');
    const open = status === 'open', after = q.after === undefined ? null : (q.after as string).toLowerCase();
    await this.operators.require(actor, 'read');
    return this.operators.read(actor, async db => {
      const canManage = (await db.query(`SELECT 1 FROM platform_operator_roles WHERE person_id=$1 AND role='identity_operator' AND ${currentOperatorRole()}`, [actor])).rowCount === 1;
      // Open requests oldest first (the queue); closed ones newest first (history).
      const rows = (await db.query<QueueRow>(`SELECT ${columns.split(',').map(name => `r.${name}`).join(',')},p.status AS person_status,k.created_at AS key_created_at,
          EXISTS(SELECT 1 FROM platform_operator_roles o WHERE o.person_id=r.person_id AND ${currentOperatorRole('o')}) AS protected_operator,
          COALESCE((SELECT json_agg(json_build_object('by',a.approved_by,'at',a.approved_at,'reference',a.reference) ORDER BY a.approved_at,a.approved_by)
            FROM account_recovery_approvals a WHERE a.request_id=r.id),'[]'::json) AS approvals,
          ARRAY(SELECT l.subject FROM iam_subject_links l WHERE l.person_id=r.person_id ORDER BY l.created_at,l.subject) AS sign_in_ids
        FROM account_recovery_requests r JOIN persons p ON p.id=r.person_id JOIN account_recovery_keys k ON k.id=r.key_id
        WHERE ${open ? openRow : `NOT (${openRow})`}
          AND ($1::uuid IS NULL OR (r.requested_at,r.id) ${open ? '>' : '<'} (SELECT c.requested_at,c.id FROM account_recovery_requests c WHERE c.id=$1))
        ORDER BY r.requested_at ${open ? 'ASC' : 'DESC'},r.id ${open ? 'ASC' : 'DESC'} LIMIT $2`, [after, pageSize + 1])).rows;
      const page = rows.slice(0, pageSize);
      return { contract: adminRecoveryRequestsContract, status, canManage, policy: policyView(),
        requests: page.map(row => ({ ...view(row), personId: row.person_id, personStatus: row.person_status, protectedOperator: row.protected_operator,
          // The operator finds the sign-in account by this ID, never by an address someone claims in a message.
          signInIds: open && canManage ? row.sign_in_ids : [],
          keySavedAt: row.key_created_at.toISOString(), notifiedAt: row.notified_at?.toISOString() ?? null,
          approvals: row.approvals.map(item => ({ by: item.by, at: new Date(item.at).toISOString(), reference: item.reference })),
          approvedByYou: row.approvals.some(item => item.by === actor.toLowerCase()), closedBy: row.closed_by, reference: row.reference })),
        nextCursor: rows.length > pageSize ? page.at(-1)!.id : null };
    }, auth);
  }

  /** Body `{ action, reference }`, and `newEmail` for an approval. Everything except declining needs a second sign-in step. */
  async decide(actor: string, requestId: string, input: unknown, auth?: AuthenticatedSubject) {
    await this.operators.require(actor, 'people');
    if (!validId(requestId)) return fail(404, 'recovery_request_not_found');
    if (!record(input) || typeof input.action !== 'string' || !Object.hasOwn(actionKeys, input.action) ||
        !only(input, actionKeys[input.action as Action]) || !validOperatorReference(input.reference)) return fail(400, 'invalid_recovery_decision');
    const action = input.action as Action, reference = input.reference, me = actor.toLowerCase();
    const email = action === 'approve' ? recoveryEmail(input.newEmail) : null;
    if (action === 'approve' && !email) return fail(400, 'invalid_recovery_email');
    if (action !== 'decline') requirePrivilegedStepUp(auth);
    return transaction(this.pool, async db => {
      await lockOperatorClientAuthentication(db, auth);
      const personId = (await db.query<{ person_id: string }>('SELECT person_id FROM account_recovery_requests WHERE id=$1', [requestId.toLowerCase()])).rows[0]?.person_id;
      if (!personId) return fail(404, 'recovery_request_not_found');
      if (personId === me) return fail(403, 'self_recovery_decision_forbidden');
      // Lock both people in a fixed order, as person-controls does.
      const people = (await db.query<{ id: string; status: string }>('SELECT id,status FROM persons WHERE id=ANY($1::uuid[]) ORDER BY id FOR UPDATE', [[me, personId]])).rows;
      if (people.find(person => person.id === me)?.status !== 'active') return fail(403, 'operator_access_denied');
      const grant = await db.query(`SELECT 1 FROM platform_operator_roles WHERE person_id=$1 AND role='identity_operator' AND ${currentOperatorRole()} FOR SHARE`, [me]);
      if (!grant.rowCount) return fail(403, 'operator_access_denied');
      await currentOperatorAuthentication(db, me, auth);
      const row = (await db.query<RequestRow>(`SELECT ${columns} FROM account_recovery_requests WHERE id=$1 FOR UPDATE`, [requestId.toLowerCase()])).rows[0]!;
      const audit = (name: string) => db.query(`INSERT INTO operator_audit_events(actor_person_id,action,target_type,target_id,reference)
        VALUES($1,$2,'recovery_request',$3,$4)`, [me, `account.recovery_${name}`, row.id, reference]);
      const done = async (changed: boolean) => {
        const current = (await db.query<RequestRow>(`SELECT ${columns} FROM account_recovery_requests WHERE id=$1`, [row.id])).rows[0]!;
        const approvals = (await db.query<{ count: number }>('SELECT count(*)::int AS count FROM account_recovery_approvals WHERE request_id=$1', [row.id])).rows[0]!.count;
        await currentOperatorAuthentication(db, me, auth);
        return { contract: adminRecoveryRequestsContract, policy: policyView(), request: { ...view(current), personId, approvalCount: approvals }, action, changed };
      };
      const closing = action === 'complete' ? 'completed' : action === 'decline' ? 'declined' : null;
      if (closing && row.status === closing && row.closed_by === me && row.reference === reference) return done(false);
      if (row.closed_at || isExpired(row)) return fail(409, 'recovery_request_closed');
      if (action === 'decline') {
        await db.query(`UPDATE account_recovery_requests SET status='declined',closed_at=clock_timestamp(),closed_by=$2,reference=$3,contact_digest=NULL WHERE id=$1`, [row.id, me, reference]);
        await audit('declined');
        return done(true);
      }
      const protectedTarget = await db.query(`SELECT 1 FROM platform_operator_roles WHERE person_id=$1 AND ${currentOperatorRole()} FOR SHARE`, [personId]);
      if (protectedTarget.rowCount) return fail(409, 'protected_operator_person');
      if (people.find(person => person.id === personId)?.status !== 'active') return fail(409, 'recovery_person_suspended');
      if (action === 'notice_sent') {
        if (row.status !== 'requested') return done(false);
        await db.query(`UPDATE account_recovery_requests SET status='waiting',notified_at=t.now,notified_by=$2,
          wait_ends_at=t.now+make_interval(days=>$3),expires_at=t.now+make_interval(days=>$4)
          FROM (SELECT clock_timestamp() AS now) t WHERE id=$1`, [row.id, me, recoveryPolicy.waitDays, recoveryPolicy.waitDays + recoveryPolicy.finishDays]);
        await audit('notice_sent');
        return done(true);
      }
      if (row.status === 'requested') return fail(409, 'recovery_notice_required');
      if (row.wait_ends_at!.getTime() > Date.now()) return fail(409, 'recovery_wait_not_over');
      if (action === 'approve') {
        // The address came from the key holder; a different one means the operator is writing to someone else.
        if (!sameHash(row.contact_digest!, contactDigest(row.id, email!))) return fail(409, 'recovery_email_mismatch');
        if (row.status === 'approved') return done(false);
        const added = await db.query(`INSERT INTO account_recovery_approvals(request_id,approved_by,reference) VALUES($1,$2,$3)
          ON CONFLICT (request_id,approved_by) DO NOTHING`, [row.id, me, reference]);
        if (!added.rowCount) return fail(409, 'recovery_second_operator_required');
        await audit('approved');
        const count = (await db.query<{ count: number }>('SELECT count(*)::int AS count FROM account_recovery_approvals WHERE request_id=$1', [row.id])).rows[0]!.count;
        if (count >= recoveryPolicy.approvals) await db.query("UPDATE account_recovery_requests SET status='approved' WHERE id=$1", [row.id]);
        return done(true);
      }
      if (row.status !== 'approved') return fail(409, 'recovery_approvals_required');
      // Every earlier sign-in ends, so whoever held the old address or password starts again.
      await db.query(`UPDATE persons SET session_not_before=GREATEST(session_not_before,floor(extract(epoch FROM clock_timestamp()))::bigint+1),
        status_version=status_version+1,updated_at=now() WHERE id=$1`, [personId]);
      await db.query('DELETE FROM peer_session_receipts WHERE person_id=$1', [personId]);
      await db.query(`UPDATE account_recovery_keys SET status='used',ended_at=clock_timestamp() WHERE person_id=$1 AND status='active'`, [personId]);
      await db.query(`UPDATE account_recovery_requests SET status='completed',closed_at=clock_timestamp(),closed_by=$2,reference=$3,contact_digest=NULL WHERE id=$1`, [row.id, me, reference]);
      await audit('completed');
      return done(true);
    });
  }
}
