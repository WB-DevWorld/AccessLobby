import { createHash, randomBytes } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { AuthenticatedSubject } from './auth.js';
import { maximumSessionLifetimeSeconds, recordSessionRevocation } from './logout.js';
import { lockRequestAuthentication, RequestAuthenticationError } from './request-authentication.js';
import type { VerifiedBudgetSubject } from './request-budget.js';

/** Called once the presented receipt matched a stored capability for this client. */
export type ReceiptAdmission = (subject: VerifiedBudgetSubject) => void;

export class PeerSessionError extends Error {
  constructor(public readonly status: number, public readonly code: string) { super(code); }
}
interface ReceiptRow { issuer: string; sid: string; client_id: string; person_id: string; expires_at: Date;
  absolute_expires_at: Date | null; auth_time: string | null; person_status: string }
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
export const peerSessionContract = 'accesslobby.peer-session.v0.1';
/** SES-008: receipts that follow the sign-in instead of the access token. */
export const followingPeerSessionContract = 'accesslobby.peer-session.v0.2';
export const peerSessionContracts = [peerSessionContract, followingPeerSessionContract] as const;
/** The owner's standard profile (ADR 022 decision 2): 2 hours idle, 12 hours at most. */
export const receiptIdleSeconds = 2 * 60 * 60;
export const receiptMaximumSeconds = 12 * 60 * 60;
/** Activity moves the idle limit at most this often, so checks stay cheap. */
const idleWriteIntervalSeconds = 60;

/** When a v0.2 receipt must end. Normally 12 hours after the password was typed.
 * The realm ends an ordinary sign-in after 10 hours, so one that is older can
 * only be a person who chose to stay signed in on this device (SES-004): their
 * receipt lasts 12 hours at a time, within that sign-in's 30 days. */
export function receiptAbsoluteExpiry(now: number, authTime: number | undefined, bearerExpiresAt: number): number {
  if (authTime === undefined || authTime > now + 60) return bearerExpiresAt;
  const ordinary = authTime + receiptMaximumSeconds;
  return ordinary - now >= 60 * 60 ? ordinary : Math.min(now + receiptMaximumSeconds, authTime + maximumSessionLifetimeSeconds);
}

/** First-party, per-session capabilities; no refresh/access token is retained or exposed by status. */
export class PeerSessions {
  constructor(private readonly pool: Pool, private readonly issuer: string,
    private readonly allowedClient: (client: string) => Promise<boolean>,
    private readonly admitted: (person: string, client: string) => Promise<boolean> = async () => true) {}

  async issue(actor: AuthenticatedSubject, personId: string, following = false) {
    const now = Math.floor(Date.now() / 1000);
    if (actor.issuer !== this.issuer || !actor.sid || !Number.isSafeInteger(actor.expiresAt) || actor.expiresAt! <= now) {
      throw new PeerSessionError(400, 'session_receipt_unavailable');
    }
    // Policy callbacks may use this pool. Complete them before checking out the
    // transaction client, then fence current database authority below.
    if (!await this.allowedClient(actor.client) || !await this.admitted(personId, actor.client)) {
      throw new PeerSessionError(401, 'invalid_peer_session');
    }
    const absolute = following ? receiptAbsoluteExpiry(now, actor.authTime, actor.expiresAt!) : null;
    const expiresAt = absolute === null ? Math.min(now + 3600, actor.expiresAt!) : Math.min(now + receiptIdleSeconds, absolute);
    const receipt = randomBytes(32).toString('base64url');
    const db = await this.pool.connect();
    try {
      await db.query('BEGIN');
      await db.query("SET LOCAL statement_timeout='5000ms'");
      await lockRequestAuthentication(db, personId, actor);
      if (await this.currentAdmission(db, personId, actor.client) === null) throw new PeerSessionError(401, 'invalid_peer_session');
      await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [JSON.stringify(['peer-receipts', actor.issuer, actor.sid, actor.client])]);
      await db.query("DELETE FROM peer_session_receipts WHERE expires_at < now() - interval '2 hours'");
      const count = await db.query<{ count: string }>(`SELECT count(*) FROM peer_session_receipts
        WHERE issuer=$1 AND sid=$2 AND client_id=$3 AND expires_at>now()`, [actor.issuer, actor.sid, actor.client]);
      if (Number(count.rows[0]!.count) >= 64) throw new PeerSessionError(429, 'session_receipt_limit');
      await db.query(`INSERT INTO peer_session_receipts(receipt_hash,issuer,sid,client_id,person_id,expires_at,auth_time,absolute_expires_at)
        VALUES($1,$2,$3,$4,$5,to_timestamp($6),$7,to_timestamp($8))`,
      [hash(receipt), actor.issuer, actor.sid, actor.client, personId, expiresAt, actor.authTime ?? null, absolute]);
      const admittedUntil = await this.requireAdmission(db, personId, actor.client);
      await lockRequestAuthentication(db, personId, actor);
      if (expiresAt <= Math.floor(Date.now() / 1000) || admittedUntil <= Date.now()) throw new PeerSessionError(401, 'invalid_peer_session');
      await db.query('COMMIT');
      if (absolute !== null) return { contract: followingPeerSessionContract, receipt, expiresAt: absolute, idleExpiresAt: expiresAt,
        idleTimeoutSeconds: receiptIdleSeconds, checkAfterSeconds: 30, offlineGraceSeconds: 90 };
      return { contract: peerSessionContract, receipt, expiresAt, checkAfterSeconds: 30, offlineGraceSeconds: 90 };
    } catch (error) {
      await db.query('ROLLBACK');
      if (error instanceof RequestAuthenticationError) throw new PeerSessionError(401, 'invalid_peer_session');
      throw error;
    }
    finally { db.release(); }
  }

  /** Return the locked admission deadline, not a boolean that can become stale
   * while later authentication queries wait. Infinity has no grant deadline. */
  private async currentAdmission(db: PoolClient, person: string, client: string): Promise<number | null> {
    const app = (await db.query<{ id: string; status: string; trust_class: string; admission: string }>(
      'SELECT id,status,trust_class,admission FROM applications WHERE client_id=$1 FOR SHARE', [client])).rows[0];
    if (!app) return Infinity; // The already-completed legacy allowlist policy applies.
    if (app.status !== 'active' || app.trust_class !== 'first_party') return null;
    // The first-party account portal retains its accepted person eligibility.
    if (client === 'accesslobby-web' || app.admission === 'authenticated_open') return Infinity;
    const grant = (await db.query<{ status: string; expires_at: Date | null }>(
      'SELECT status,expires_at FROM application_grants WHERE application_id=$1 AND person_id=$2 FOR SHARE', [app.id, person])).rows[0];
    if (grant?.status !== 'active') return null;
    const deadline = grant.expires_at?.getTime() ?? Infinity;
    return deadline > Date.now() ? deadline : null;
  }

  private async requireAdmission(db: PoolClient, person: string, client: string) {
    const deadline = await this.currentAdmission(db, person, client);
    if (deadline === null) throw new PeerSessionError(401, 'invalid_peer_session');
    return deadline;
  }

  private async lockReceipt(db: PoolClient, previous: ReceiptRow, receipt: string, client: string, write: boolean): Promise<ReceiptRow> {
    // Same application → person order as issuance, suspension and lifecycle.
    await db.query('SELECT id FROM applications WHERE client_id=$1 FOR SHARE', [client]);
    const person = (await db.query<{ status: string }>('SELECT status FROM persons WHERE id=$1 FOR SHARE', [previous.person_id])).rows[0];
    const row = (await db.query<Omit<ReceiptRow, 'person_status'>>(`SELECT issuer,sid,client_id,person_id,expires_at,absolute_expires_at,auth_time
      FROM peer_session_receipts WHERE receipt_hash=$1 FOR ${write ? 'UPDATE' : 'SHARE'}`, [hash(receipt)])).rows[0];
    if (!person || !row || row.issuer !== this.issuer || row.client_id !== client || row.person_id !== previous.person_id ||
        row.sid !== previous.sid) throw new PeerSessionError(401, 'invalid_peer_session');
    return { ...row, person_status: person.status };
  }

  private async active(db: PoolClient, row: ReceiptRow, ownEnding = false): Promise<boolean> {
    if (row.person_status !== 'active') return false;
    const admittedUntil = await this.currentAdmission(db, row.person_id, row.client_id);
    if (admittedUntil === null) return false;
    if (!ownEnding && (await db.query(`SELECT 1 FROM revoked_oidc_sessions
      WHERE issuer=$1 AND sid=$2 AND expires_at>clock_timestamp()
        AND ($3::bigint IS NULL OR ended_at>=to_timestamp($3))`, [row.issuer, row.sid, row.auth_time])).rowCount) return false;
    // Table/row waits consume both receipt and grant life. Held row locks
    // protect the stored values, but never stop their wall-clock deadlines.
    const now = Date.now();
    return row.expires_at.getTime() > now && admittedUntil > now;
  }

  private async find(receipt: string, client: string): Promise<ReceiptRow> {
    if (!/^[A-Za-z0-9_-]{43}$/.test(receipt) || !/^[a-z0-9_-]{1,80}$/.test(client)) {
      throw new PeerSessionError(401, 'invalid_peer_session');
    }
    const result = await this.pool.query<ReceiptRow>(`SELECT r.*,p.status AS person_status
      FROM peer_session_receipts r JOIN persons p ON p.id=r.person_id WHERE receipt_hash=$1`, [hash(receipt)]);
    const row = result.rows[0];
    if (!row || row.issuer !== this.issuer || row.client_id !== client) throw new PeerSessionError(401, 'invalid_peer_session');
    return row;
  }

  /** A v0.2 check also counts as activity, unless the peer says the request
   * was made by the page on its own (`background`). */
  async status(receipt: string, client: string, admit?: ReceiptAdmission, background = false) {
    const previous = await this.find(receipt, client);
    admit?.({ personId: previous.person_id, clientId: client });
    const policy = await this.allowedClient(client) && await this.admitted(previous.person_id, client);
    const db = await this.pool.connect();
    try {
      await db.query('BEGIN'); await db.query("SET LOCAL statement_timeout='5000ms'");
      const following = previous.absolute_expires_at !== null;
      const row = await this.lockReceipt(db, previous, receipt, client, following);
      const active = policy && await this.active(db, row);
      if (following && active && !background) await this.recordActivity(db, row, receipt);
      await db.query('COMMIT');
      if (row.absolute_expires_at) return { contract: followingPeerSessionContract, active,
        expiresAt: Math.floor(row.absolute_expires_at.getTime() / 1000), idleExpiresAt: Math.floor(row.expires_at.getTime() / 1000),
        checkAfterSeconds: 30 };
      return { contract: peerSessionContract, active, expiresAt: Math.floor(row.expires_at.getTime() / 1000), checkAfterSeconds: 30 };
    } catch (error) { await db.query('ROLLBACK'); throw error; }
    finally { db.release(); }
  }

  /** The row is locked and was active a moment ago. The database clock decides,
   * and an idle limit that has just passed is never revived. */
  private async recordActivity(db: PoolClient, row: ReceiptRow, receipt: string) {
    const moved = await db.query<{ expires_at: Date }>(`UPDATE peer_session_receipts
      SET expires_at=LEAST(absolute_expires_at, date_trunc('second', clock_timestamp()) + make_interval(secs => $2))
      WHERE receipt_hash=$1 AND expires_at>clock_timestamp()
        AND expires_at < LEAST(absolute_expires_at, clock_timestamp() + make_interval(secs => $3))
      RETURNING expires_at`, [hash(receipt), receiptIdleSeconds, receiptIdleSeconds - idleWriteIntervalSeconds]);
    if (moved.rows[0]) row.expires_at = moved.rows[0].expires_at;
  }

  async end(receipt: string, client: string, admit?: ReceiptAdmission) {
    const previous = await this.find(receipt, client);
    admit?.({ personId: previous.person_id, clientId: client });
    if (!await this.allowedClient(client) || !await this.admitted(previous.person_id, client)) {
      throw new PeerSessionError(401, 'invalid_peer_session');
    }
    const db = await this.pool.connect();
    try {
      await db.query('BEGIN'); await db.query("SET LOCAL statement_timeout='5000ms'");
      const row = await this.lockReceipt(db, previous, receipt, client, true);
      // An exact own ending is idempotent only while this same capability still
      // exists and has current person, admission and expiry. No erased snapshot
      // can end a later receipt or browser authentication.
      const event = 'peer-end:' + hash(receipt);
      const prior = await db.query('SELECT 1 FROM oidc_logout_events WHERE issuer=$1 AND jti=$2', [row.issuer, event]);
      if (!await this.active(db, row, Boolean(prior.rowCount))) throw new PeerSessionError(401, 'invalid_peer_session');
      // A first ending must still own current authority when the marker write
      // resolves a concurrent SID conflict. Only this exact recorded retry can
      // succeed after the same SID has already ended.
      await recordSessionRevocation(db, row.issuer, row.sid, event, { requireCurrentSession: !prior.rowCount, authTime: row.auth_time });
      if (!await this.active(db, row, true)) throw new PeerSessionError(401, 'invalid_peer_session');
      await db.query('COMMIT');
      return { contract: row.absolute_expires_at ? followingPeerSessionContract : peerSessionContract, active: false, ended: true };
    } catch (error) {
      await db.query('ROLLBACK');
      if (error instanceof RequestAuthenticationError) throw new PeerSessionError(401, 'invalid_peer_session');
      throw error;
    }
    finally { db.release(); }
  }
}
