import type { PoolClient } from 'pg';
import type { AuthenticatedSubject } from './auth.js';
import { currentDeviceCutoff, isCurrentDevice, isCurrentPersonAuthentication } from './identity.js';

export class RequestAuthenticationError extends Error {
  constructor(public readonly status: number, public readonly code: string) { super(code); }
}

/** Fence the verified calling client before taking person or domain locks.
 * The HTTP boundary already verified signature, issuer, audience and legacy
 * allowlisting; a stored registry row takes precedence through commit. */
export async function lockRequestClientAuthentication(db: PoolClient, actor: AuthenticatedSubject): Promise<void> {
  const ended = (): never => { throw new RequestAuthenticationError(401, 'session_ended'); };
  const unexpired = () => Number.isSafeInteger(actor?.expiresAt) && actor.expiresAt! > Math.floor(Date.now() / 1000);
  if (!actor || typeof actor.issuer !== 'string' || !actor.issuer || typeof actor.subject !== 'string' || !actor.subject ||
      typeof actor.client !== 'string' || !/^[a-z0-9_-]{1,80}$/.test(actor.client) ||
      (actor.sid !== undefined && (typeof actor.sid !== 'string' || !actor.sid)) || !unexpired()) return ended();
  const application = (await db.query<{ status: string; trust_class: string }>(
    'SELECT status,trust_class FROM applications WHERE client_id=$1 FOR SHARE', [actor.client])).rows[0];
  // A missing row retains the already-verified legacy allowlist. A stored row
  // always takes precedence, including suspension and non-first-party trust.
  if (application && (application.status !== 'active' || application.trust_class !== 'first_party')) return ended();
  if (!unexpired()) return ended();
}

/** Call first before person locks, then again before completion.
 * All queries use the caller's transaction: application → person → provider link.
 * Only idempotent own shared logout may permit an already-ended browser SID. */
export async function lockRequestAuthentication(db: PoolClient, personId: string, actor: AuthenticatedSubject,
  options: { allowEndedSession?: boolean; closedByMerge?: boolean } = {}): Promise<void> {
  const ended = (): never => { throw new RequestAuthenticationError(401, 'session_ended'); };
  const unexpired = () => Number.isSafeInteger(actor?.expiresAt) && actor.expiresAt! > Math.floor(Date.now() / 1000);
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(personId)) return ended();
  await lockRequestClientAuthentication(db, actor);
  const person = (await db.query<{ status: string; session_not_before: string }>(
    'SELECT status,session_not_before FROM persons WHERE id=$1 FOR SHARE', [personId])).rows[0];
  if (!person || !unexpired()) return ended();
  // MRG-001: only the caller that then checks the open merge asks for a suspended account.
  if (person.status !== (options.closedByMerge ? 'suspended' : 'active')) throw new RequestAuthenticationError(403, 'identity_suspended');
  if (!isCurrentPersonAuthentication({ sessionNotBefore: Number(person.session_not_before) }, actor)) return ended();
  const link = await db.query('SELECT 1 FROM iam_subject_links WHERE person_id=$1 AND issuer=$2 AND subject=$3 FOR SHARE',
    [personId, actor.issuer, actor.subject]);
  if (!link.rowCount) return ended();
  if (!options.allowEndedSession && !isCurrentDevice(await currentDeviceCutoff(db, personId), actor)) return ended();
  if (actor.sid && !options.allowEndedSession) {
    const revoked = await db.query(`SELECT 1 FROM revoked_oidc_sessions
      WHERE issuer=$1 AND sid=$2 AND expires_at>clock_timestamp() AND ($3::bigint IS NULL OR ended_at>=to_timestamp($3))`, [actor.issuer, actor.sid, actor.authTime ?? null]);
    if (revoked.rowCount) return ended();
  }
  if (!unexpired()) return ended();
}
