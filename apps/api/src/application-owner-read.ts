import type { PoolClient } from 'pg';
import type { AuthenticatedSubject } from './auth.js';
import { ApplicationError, currentGrantOwnerAuthentication, lockApplicationOwnerClientAuthentication } from './applications.js';

export async function lockApplicationOwnerReadClient(db: PoolClient, actor: AuthenticatedSubject) {
  if (!actor || actor.client !== 'accesslobby-web') throw new ApplicationError(403, 'first_party_only');
  await lockApplicationOwnerClientAuthentication(db, actor);
}

/** New owner read models always require the verified first-party HTTP context. */
export async function authenticateApplicationOwnerRead(db: PoolClient, owner: string, actor: AuthenticatedSubject) {
  if (!actor || actor.client !== 'accesslobby-web') throw new ApplicationError(403, 'first_party_only');
  const person = (await db.query<{ status: string; session_not_before: string }>(
    'SELECT status,session_not_before FROM persons WHERE id=$1 FOR SHARE', [owner])).rows[0];
  if (!person) throw new ApplicationError(401, 'session_ended');
  await currentGrantOwnerAuthentication(db, owner, person, actor);
}
