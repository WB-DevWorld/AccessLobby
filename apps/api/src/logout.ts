import { createRemoteJWKSet, jwtVerify } from 'jose';
import type { Pool, PoolClient } from 'pg';
import type { AuthenticatedSubject } from './auth.js';
import { lockRequestAuthentication, RequestAuthenticationError } from './request-authentication.js';

const eventName = 'http://schemas.openid.net/event/backchannel-logout';

/** Longest AccessLobby sign-in this API is ready for: 30 days (SES-003). The
 * realm's SSO maximum must never exceed it. Nothing may outlive a revocation
 * marker, or an ended session would become active again. This does not lengthen
 * any session or receipt. */
export const maximumSessionLifetimeSeconds = 30 * 24 * 60 * 60;
/** Margin for clock skew, a receipt issued just before the session ended and
 * slow transactions. */
export const revocationMarkerMarginSeconds = 60 * 60;
/** The single lifetime of a `revoked_oidc_sessions` marker. */
export const revocationMarkerLifetimeSeconds = maximumSessionLifetimeSeconds + revocationMarkerMarginSeconds;
/** Replay detection for logout events and own-ending keys lasts at least as
 * long as the marker it created, so an expired event cannot recreate or
 * extend a marker that is still in force. */
export const logoutEventRetentionSeconds = revocationMarkerLifetimeSeconds;
/** Expired rows removed per revocation write. Expired rows are never read as
 * current, so bounded cleanup keeps each logout transaction short while the
 * longer window multiplies table size. */
export const revocationCleanupBatchSize = 500;

export function logoutVerifier(issuer: string, jwksUri: string, clientId: string) {
  const keys = createRemoteJWKSet(new URL(jwksUri));
  return async (token: string) => {
    const { payload } = await jwtVerify(token, keys, {
      issuer, audience: clientId, algorithms: ['RS256'], clockTolerance: 5, maxTokenAge: '5 minutes'
    });
    const events = payload.events as Record<string, unknown> | undefined;
    if (!events || typeof events !== 'object' ||
        !Object.hasOwn(events, eventName) ||
        events[eventName] === null || typeof events[eventName] !== 'object' ||
        Array.isArray(events[eventName]) || Object.keys(events[eventName]).length !== 0 ||
        Object.keys(events).length !== 1 ||
        typeof payload.sid !== 'string' || !payload.sid ||
        typeof payload.jti !== 'string' || !payload.jti ||
        typeof payload.iat !== 'number' || 'nonce' in payload) {
      throw new Error('Invalid logout token');
    }
    return { sid: payload.sid, jti: payload.jti };
  };
}

export class SessionRevocations {
  constructor(private readonly pool: Pool) {}

  /** Browser self-logout validates the current linked subject in the same
   * transaction as its own marker. Repeating an ended own logout is safe. */
  async revokeAuthenticated(actor: AuthenticatedSubject, personId: string, eventKey: string): Promise<boolean> {
    if (!actor?.sid || typeof eventKey !== 'string' || !eventKey || eventKey.length > 512) {
      throw new RequestAuthenticationError(401, 'session_ended');
    }
    const db = await this.pool.connect();
    try {
      await db.query('BEGIN');
      await db.query("SET LOCAL statement_timeout='5000ms'");
      await lockRequestAuthentication(db, personId, actor, { allowEndedSession: true });
      const changed = await recordSessionRevocation(db, actor.issuer, actor.sid, eventKey);
      await lockRequestAuthentication(db, personId, actor, { allowEndedSession: true });
      await db.query('COMMIT');
      return changed;
    } catch (error) { await db.query('ROLLBACK'); throw error; }
    finally { db.release(); }
  }

  async revoke(issuer: string, sid: string, jti: string) {
    const db = await this.pool.connect();
    try {
      await db.query('BEGIN');
      if (!await recordSessionRevocation(db, issuer, sid, jti)) { await db.query('ROLLBACK'); return false; }
      await db.query('COMMIT');
      return true;
    } catch (error) { await db.query('ROLLBACK'); throw error; }
    finally { db.release(); }
  }

  /** Ended, unless the password was typed again after the ending. Without a
   * sign-in time an ended session never becomes current again. */
  async isRevoked(issuer: string, sid: string, authTime?: number) {
    const result = await this.pool.query(`SELECT 1 FROM revoked_oidc_sessions
      WHERE issuer = $1 AND sid = $2 AND expires_at > now()
      AND ($3::bigint IS NULL OR ended_at >= to_timestamp($3))`, [issuer, sid, authTime ?? null]);
    return Boolean(result.rowCount);
  }
}

/** Marker primitive for stores that already own a transaction. It never checks
 * out a second pool connection or retries an uncertain write. */
export async function recordSessionRevocation(db: PoolClient, issuer: string, sid: string, eventKey: string,
  options: { requireCurrentSession?: boolean; authTime?: string | null } = {}): Promise<boolean> {
  // Bounded, oldest-first cleanup by primary key. SKIP LOCKED keeps a
  // concurrent revocation from waiting on another transaction's cleanup of
  // the same expired rows; any remainder is removed by later writes.
  await db.query(`DELETE FROM oidc_logout_events WHERE (issuer, jti) IN (SELECT issuer, jti FROM oidc_logout_events
    WHERE received_at < now() - make_interval(secs => $1) ORDER BY received_at LIMIT $2 FOR UPDATE SKIP LOCKED)`,
  [logoutEventRetentionSeconds, revocationCleanupBatchSize]);
  await db.query(`DELETE FROM revoked_oidc_sessions WHERE (issuer, sid) IN (SELECT issuer, sid FROM revoked_oidc_sessions
    WHERE expires_at < now() ORDER BY expires_at LIMIT $1 FOR UPDATE SKIP LOCKED)`, [revocationCleanupBatchSize]);
  // An event older than the retention window that cleanup has not reached yet
  // is treated as absent, exactly as if it had been deleted.
  const prior = await db.query(`INSERT INTO oidc_logout_events (issuer, jti) VALUES ($1, $2)
    ON CONFLICT (issuer, jti) DO UPDATE SET received_at = EXCLUDED.received_at
    WHERE oidc_logout_events.received_at < now() - make_interval(secs => $3)
    RETURNING jti`, [issuer, eventKey, logoutEventRetentionSeconds]);
  if (!prior.rowCount) return false;
  const marker = await db.query(`INSERT INTO revoked_oidc_sessions (issuer, sid, expires_at, ended_at)
    VALUES ($1, $2, now() + make_interval(secs => $3), clock_timestamp())
    ON CONFLICT (issuer, sid) DO UPDATE SET expires_at = GREATEST(revoked_oidc_sessions.expires_at, EXCLUDED.expires_at),
      ended_at = GREATEST(revoked_oidc_sessions.ended_at, EXCLUDED.ended_at)
    ${options.requireCurrentSession ? `WHERE revoked_oidc_sessions.expires_at<=clock_timestamp()
      OR revoked_oidc_sessions.ended_at<to_timestamp($4::bigint)` : ''}
    RETURNING sid`, [issuer, sid, revocationMarkerLifetimeSeconds, ...(options.requireCurrentSession ? [options.authTime ?? null] : [])]);
  if (!marker.rowCount) throw new RequestAuthenticationError(401, 'session_ended');
  return true;
}

/** Marks several sign-ins ended in the caller's transaction, for "Sign out
 * other devices" (SES-006). There is no logout event to replay: repeating it
 * only keeps the same markers. Sorted, so concurrent callers lock in one order. */
export async function recordSessionRevocations(db: PoolClient, sessions: readonly { issuer: string; sid: string }[]): Promise<void> {
  if (!sessions.length) return;
  await db.query(`INSERT INTO revoked_oidc_sessions (issuer, sid, expires_at, ended_at)
    SELECT issuer, sid, now() + make_interval(secs => $3), clock_timestamp() FROM unnest($1::text[], $2::text[]) AS ended(issuer, sid)
    GROUP BY issuer, sid ORDER BY issuer, sid
    ON CONFLICT (issuer, sid) DO UPDATE SET expires_at = GREATEST(revoked_oidc_sessions.expires_at, EXCLUDED.expires_at),
      ended_at = GREATEST(revoked_oidc_sessions.ended_at, EXCLUDED.ended_at)`,
  [sessions.map(session => session.issuer), sessions.map(session => session.sid), revocationMarkerLifetimeSeconds]);
}
