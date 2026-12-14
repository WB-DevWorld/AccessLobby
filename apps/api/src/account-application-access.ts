import type { Pool, PoolClient } from 'pg';
import type { AuthenticatedSubject } from './auth.js';
import { applicationLaunchUrl } from './application-launch.js';
import { isCurrentPersonAuthentication } from './identity.js';
import { OperatorError } from './operators.js';
import { validId } from './organizations.js';
import { lockRequestClientAuthentication, RequestAuthenticationError } from './request-authentication.js';

export const accountApplicationAccessContract = 'accesslobby.account-application-access.v0.1' as const;
const pageSize = 25;
const fail = (status: number, code: string): never => { throw new OperatorError(status, code); };
const unexpired = (actor: AuthenticatedSubject) => Number.isSafeInteger(actor.expiresAt) && actor.expiresAt! > Math.floor(Date.now() / 1000);

/** Call before domain/person locks; HTTP preflight cannot fence a later commit. */
export async function lockSelfServiceClient(db: PoolClient, actor: AuthenticatedSubject) {
  if (actor.client !== 'accesslobby-web' || !actor.sid || !unexpired(actor)) return fail(401, 'account_unauthorized');
  try { await lockRequestClientAuthentication(db, actor); }
  catch (error) {
    if (error instanceof RequestAuthenticationError) return fail(error.status, error.code);
    throw error;
  }
}

/** Called only with the verified HTTP subject. Keep the person lock through the read/mutation. */
export async function lockSelfServicePerson(db: PoolClient, personId: string, actor: AuthenticatedSubject) {
  if (!validId(personId)) return fail(401, 'account_unauthorized');
  await lockSelfServiceClient(db, actor);
  const person = (await db.query<{ status: string; session_not_before: string }>(
    'SELECT status,session_not_before FROM persons WHERE id=$1 FOR SHARE', [personId])).rows[0];
  if (!person || !unexpired(actor)) return fail(401, 'account_unauthorized');
  if (person.status !== 'active') return fail(403, 'identity_suspended');
  const link = await db.query('SELECT 1 FROM iam_subject_links WHERE person_id=$1 AND issuer=$2 AND subject=$3',
    [personId, actor.issuer, actor.subject]);
  if (!link.rowCount) return fail(401, 'account_unauthorized');
  if (!isCurrentPersonAuthentication({ sessionNotBefore: Number(person.session_not_before) }, actor)) return fail(401, 'session_ended');
  const revoked = await db.query('SELECT 1 FROM revoked_oidc_sessions WHERE issuer=$1 AND sid=$2 AND expires_at>clock_timestamp() AND ($3::bigint IS NULL OR ended_at>=to_timestamp($3))',
    [actor.issuer, actor.sid, actor.authTime ?? null]);
  if (revoked.rowCount || !unexpired(actor)) return fail(401, 'session_ended');
}

interface AccessRow {
  id: string; client_id: string; name: string; status: 'requested' | 'active' | 'suspended' | 'cancelled';
  admission: 'authenticated_open' | 'grant_required'; trust_class: 'unreviewed' | 'first_party' | 'external'; redirect_uri: string;
  grant_status: 'active' | 'revoked'; granted_at: Date; expires_at: Date | null; revoked_at: Date | null;
}

/** A personal assignment is the only discovery relation here, including for hidden or inactive apps. */
export class AccountApplicationAccessStore {
  constructor(private readonly pool: Pool) {}

  async list(personId: string, actor: AuthenticatedSubject, after?: unknown) {
    if (after !== undefined && !validId(after)) return fail(400, 'invalid_account_application_access_cursor');
    if (!validId(personId)) return fail(401, 'account_unauthorized');
    const db = await this.pool.connect();
    try {
      await db.query('BEGIN');
      await lockSelfServiceClient(db, actor);
      // Grant and app writers take the app lock before the person lock. Match
      // that order, then recheck current authentication before serializing rows.
      const found = await db.query<AccessRow>(`SELECT a.id,a.client_id,a.name,a.status,a.admission,a.trust_class,a.redirect_uri,
          g.status AS grant_status,g.granted_at,g.expires_at,g.revoked_at
        FROM applications a JOIN application_grants g ON g.application_id=a.id
        WHERE g.person_id=$1 AND ($2::uuid IS NULL OR a.id>$2::uuid)
        ORDER BY a.id LIMIT $3 FOR SHARE OF a,g`, [personId, after ?? null, pageSize + 1]);
      await lockSelfServicePerson(db, personId, actor);
      if (after) {
        const anchor = await db.query('SELECT 1 FROM application_grants WHERE person_id=$1 AND application_id=$2', [personId, after]);
        if (!anchor.rowCount) return fail(400, 'invalid_account_application_access_cursor');
      }
      const rows = found.rows.slice(0, pageSize);
      const links = rows.length ? (await db.query<{ application_id: string; launch_url: string | null }>(
        'SELECT application_id,launch_url FROM application_launches WHERE application_id=ANY($1::uuid[]) FOR SHARE',
        [rows.map(row => row.id)])).rows : [];
      // Launch metadata can wait after the initial person check. A separately
      // ended SID must not receive the result when that wait finishes.
      await lockSelfServicePerson(db, personId, actor);
      const grants = rows.map(row => {
        const status = row.grant_status === 'revoked' ? 'revoked' as const :
          row.expires_at !== null && row.expires_at.getTime() <= Date.now() ? 'expired' as const : 'active' as const;
        const available = row.status === 'active' && row.trust_class === 'first_party';
        const admitted = available && (row.admission === 'authenticated_open' || status === 'active');
        const reason = !available ? 'application_unavailable' as const : row.admission === 'authenticated_open' ? 'authenticated_open' as const :
          status === 'active' ? 'grant_active' as const : status === 'expired' ? 'grant_expired' as const : 'grant_revoked' as const;
        let launchUrl: string | undefined;
        const stored = links.find(link => link.application_id === row.id)?.launch_url;
        if (admitted && stored && !['accesslobby-web', 'accesslobby-api'].includes(row.client_id)) {
          try { launchUrl = applicationLaunchUrl(stored, row.redirect_uri); } catch { /* Invalid navigation metadata has no link. */ }
        }
        return { application: { id: row.id, clientId: row.client_id, name: row.name, status: row.status,
          admission: row.admission, trustClass: row.trust_class },
        grant: { status, grantedAt: row.granted_at.toISOString(), expiresAt: row.expires_at?.toISOString() ?? null,
          revokedAt: row.revoked_at?.toISOString() ?? null }, admitted, reason, ...(launchUrl ? { launchUrl } : {}) };
      });
      // A bearer may expire while waiting for metadata locks as well.
      if (!unexpired(actor)) return fail(401, 'session_ended');
      const result = { contract: accountApplicationAccessContract, grants,
        nextCursor: found.rows.length > pageSize ? rows.at(-1)!.id : null };
      await db.query('COMMIT');
      return result;
    } catch (error) { await db.query('ROLLBACK'); throw error; }
    finally { db.release(); }
  }
}
