import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { AuthenticatedSubject } from './auth.js';
import { lockRequestAuthentication } from './request-authentication.js';

/** SES-006: the person signed out their other devices at `notBefore`, keeping one sign-in. */
export interface DeviceCutoff { notBefore: number; keptIssuer: string; keptSid: string }
export interface Identity { id: string; status: 'active' | 'suspended'; sessionNotBefore?: number; deviceCutoff?: DeviceCutoff }
export interface IdentityStore { resolve(subject: AuthenticatedSubject): Promise<Identity> }

/** A transition invalidates all earlier bearer authentication, including on resume.
 * The cutoff is an integer issuer second; fresh authentication may need the next
 * second. It never extends token expiry or changes IAM credentials/lifetimes.
 *
 * Both the token issue time (`iat`) and, when the signed token carries it, the
 * sign-in time (`auth_time`) must be at or after the cutoff. A token refreshed
 * or reissued from an existing IAM session after the cutoff has a new `iat`
 * but keeps the earlier `auth_time`, so it is refused until the person actually
 * signs in again. A token without `auth_time` keeps the legacy `iat`-only rule.
 * This is the single cutoff check; every store must call it rather than
 * comparing `session_not_before` itself. */
export function isCurrentPersonAuthentication(person: Pick<Identity, 'sessionNotBefore'>,
  actor: Pick<AuthenticatedSubject, 'issuedAt' | 'authTime'>): boolean {
  const cutoff = person.sessionNotBefore ?? 0;
  if (!Number.isSafeInteger(cutoff) || cutoff < 0) return false;
  if (cutoff === 0) return true;
  if (!Number.isSafeInteger(actor.issuedAt) || actor.issuedAt! < cutoff) return false;
  // Present but malformed values were refused at token validation; refuse
  // them here too so a hand-built subject cannot skip the sign-in fence.
  if (actor.authTime === undefined) return true;
  return Number.isSafeInteger(actor.authTime) && actor.authTime >= cutoff;
}

/** False when this sign-in was ended by "Sign out other devices" (SES-006). The
 * sign-in that asked stays; any other needs a sign-in at or after the cutoff. */
export function isCurrentDevice(cutoff: DeviceCutoff | undefined,
  actor: Pick<AuthenticatedSubject, 'issuer' | 'sid' | 'issuedAt' | 'authTime'>): boolean {
  if (!cutoff || (actor.sid !== undefined && actor.sid === cutoff.keptSid && actor.issuer === cutoff.keptIssuer)) return true;
  return isCurrentPersonAuthentication({ sessionNotBefore: cutoff.notBefore }, actor);
}

/** Call with the person row locked: "Sign out other devices" takes it FOR UPDATE. */
export async function currentDeviceCutoff(db: PoolClient, personId: string): Promise<DeviceCutoff | undefined> {
  const row = (await db.query<{ not_before: string; kept_issuer: string; kept_sid: string }>(
    'SELECT not_before,kept_issuer,kept_sid FROM person_device_cutoffs WHERE person_id=$1', [personId])).rows[0];
  return row && { notBefore: Number(row.not_before), keptIssuer: row.kept_issuer, keptSid: row.kept_sid };
}

export class PostgresIdentityStore implements IdentityStore {
  constructor(private readonly pool: Pool) {}

  /** One read of the link, the person and the device cutoff together. */
  private async known(db: Pool | PoolClient, issuer: string, subject: string): Promise<Identity | null> {
    const row = (await db.query<{ id: string; status: Identity['status']; session_not_before: string;
      not_before: string | null; kept_issuer: string | null; kept_sid: string | null }>(
      `SELECT p.id,p.status,p.session_not_before,c.not_before,c.kept_issuer,c.kept_sid
        FROM iam_subject_links l JOIN persons p ON p.id=l.person_id LEFT JOIN person_device_cutoffs c ON c.person_id=p.id
        WHERE l.issuer=$1 AND l.subject=$2`, [issuer, subject])).rows[0];
    if (!row) return null;
    const cutoff = Number(row.session_not_before);
    return { id: row.id, status: row.status, ...(cutoff > 0 ? { sessionNotBefore: cutoff } : {}),
      ...(row.not_before !== null ? { deviceCutoff: { notBefore: Number(row.not_before), keptIssuer: row.kept_issuer!, keptSid: row.kept_sid! } } : {}) };
  }

  async resolve(actor: AuthenticatedSubject): Promise<Identity> {
    const { issuer, subject } = actor;
    // Every request comes through here, and nearly all are from people already
    // known: one read, no lock, so one person's parallel requests never queue.
    const known = await this.known(this.pool, issuer, subject);
    if (known) return known;
    const db: PoolClient = await this.pool.connect();
    try {
      await db.query('BEGIN');
      await db.query("SET LOCAL statement_timeout = '5000ms'");
      // The advisory lock serializes first login for a particular (issuer, subject).
      // A unique constraint remains the final protection against duplicates.
      await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [JSON.stringify([issuer, subject])]);
      const existing = await this.known(db, issuer, subject);
      if (existing) { await db.query('COMMIT'); return existing; }
      const id = randomUUID();
      await db.query('INSERT INTO persons (id, status) VALUES ($1, $2)', [id, 'active']);
      await db.query('INSERT INTO iam_subject_links (issuer, subject, person_id) VALUES ($1, $2, $3)', [issuer, subject, id]);
      // A first mapping writes durable state. Verified HTTP bearers always
      // carry expiry and must retain authority through this commit, including
      // after advisory waits. Historical trusted internal callers have no
      // bearer/expiry context. Existing mappings remain lookups so idempotent
      // own logout can apply its separate already-ended-session policy.
      if (actor.expiresAt !== undefined) await lockRequestAuthentication(db, id, actor);
      await db.query('COMMIT');
      return { id, status: 'active' };
    } catch (error) {
      await db.query('ROLLBACK');
      throw error;
    } finally {
      db.release();
    }
  }
}
