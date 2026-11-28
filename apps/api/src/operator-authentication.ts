import type { PoolClient } from 'pg';
import type { AuthenticatedSubject } from './auth.js';
import { isCurrentPersonAuthentication } from './identity.js';
import { OperatorError } from './operators.js';
import { validId } from './organizations.js';

/** Call after the operation's existing app/person/role locks and again before
 * commit. HTTP supplies the verified subject; protected internal callers retain
 * their existing explicit database authority without a browser context. */
export async function currentOperatorAuthentication(db: PoolClient, personId: string, auth?: AuthenticatedSubject) {
  if (auth === undefined) return;
  const unexpired = () => Number.isSafeInteger(auth?.expiresAt) && auth.expiresAt! > Math.floor(Date.now() / 1000);
  if (!validId(personId) || !auth || auth.client !== 'accesslobby-web' || !auth.sid || !unexpired()) {
    throw new OperatorError(401, 'session_ended');
  }
  // Callers have already acquired this person in their canonical lock order.
  const person = (await db.query<{ status: string; session_not_before: string }>(
    'SELECT status,session_not_before FROM persons WHERE id=$1 FOR SHARE', [personId])).rows[0];
  if (!person || person.status !== 'active') throw new OperatorError(403, 'operator_access_denied');
  if (!unexpired() || !isCurrentPersonAuthentication({ sessionNotBefore: Number(person.session_not_before) }, auth)) {
    throw new OperatorError(401, 'session_ended');
  }
  const link = await db.query('SELECT 1 FROM iam_subject_links WHERE person_id=$1 AND issuer=$2 AND subject=$3 FOR SHARE',
    [personId, auth.issuer, auth.subject]);
  const revoked = await db.query(`SELECT 1 FROM revoked_oidc_sessions
    WHERE issuer=$1 AND sid=$2 AND expires_at>clock_timestamp()`, [auth.issuer, auth.sid]);
  if (!link.rowCount || revoked.rowCount || !unexpired()) throw new OperatorError(401, 'session_ended');
}
