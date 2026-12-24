import type { Pool } from 'pg';
import type { AuthenticatedSubject } from './auth.js';
import { accountSessionSearch } from './account-session-query.js';
import { AccountSessionsStore } from './account-sessions.js';
import { OperatorError } from './operators.js';
import { validId } from './organizations.js';
import { endAgentPermissionsForApp } from './person-agents.js';

export const accountConnectionsContract = 'accesslobby.account-connections.v0.1' as const;
const firstPartyClient = 'accesslobby-web';
const pageSize = 25;
/** A sign-in refreshes the row at most this often, so frequent /v1/me calls do not write each time. */
const refreshSeconds = 300;
const clientPattern = /^[a-z0-9_-]{1,80}$/;
const fail = (status: number, code: string): never => { throw new OperatorError(status, code); };
const safeApplicationName = (value: string | null) => typeof value === 'string' && value.length >= 2 && value.length <= 120 &&
  !/[\x00-\x1f\x7f]/.test(value) ? value : null;

interface ConnectionRow {
  client_id: string; application_name: string | null; first_connected_at: Date; last_signed_in_at: Date;
  version: number; session_count: number; position: string;
}

const cursorPattern = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z)_([a-z0-9_-]{1,80})$/;
export type AccountConnectionQuery = { q: string; after: { at: string; clientId: string } | null };

/** Only `q` (an app name) and `after` (this list's own cursor) are accepted. */
export function accountConnectionQuery(value: unknown = {}): AccountConnectionQuery {
  const invalid = (): never => fail(400, 'invalid_account_connections_query');
  if (!value || typeof value !== 'object' || Array.isArray(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) return invalid();
  const query = value as Record<string, unknown>;
  if (Object.keys(query).some(key => key !== 'q' && key !== 'after')) return invalid();
  const q = query.q === undefined ? '' : query.q;
  if (typeof q !== 'string' || q.length > 80 || /[\x00-\x1f\x7f]/.test(q)) return invalid();
  if (query.after === undefined) return { q: q.trim(), after: null };
  const match = typeof query.after === 'string' ? cursorPattern.exec(query.after) : null;
  // Date.parse accepts an overflow such as 30 February, which PostgreSQL refuses.
  const day = match && new Date(`${match[1]!.slice(0, 10)}T00:00:00.000Z`);
  if (!match || !Number.isFinite(Date.parse(match[1]!)) || day!.toISOString().slice(0, 10) !== match[1]!.slice(0, 10)) return invalid();
  return { q: q.trim(), after: { at: match[1]!, clientId: match[2]! } };
}

/**
 * ADR 032. The apps a person has signed in to, and Disconnect. A connection is
 * the person's own record: it grants nothing, and nothing authorizes from it.
 * Disconnect ends that app's recorded sessions (the ADR 018 mechanism), so apps
 * that check their receipts end their local sessions; the app keeps its data.
 */
export class AccountConnectionsStore extends AccountSessionsStore {
  constructor(private readonly connectionsPool: Pool) { super(connectionsPool); }

  /**
   * Records that a verified token for an app reached this person. Called after
   * identity resolution; never blocks sign-in. A token issued after a
   * disconnect clears it: the person used the app again.
   */
  async record(personId: string, actor: AuthenticatedSubject): Promise<void> {
    if (!validId(personId) || actor.client === firstPartyClient || !clientPattern.test(actor.client)) return;
    const issuedAt = Number.isSafeInteger(actor.issuedAt) ? actor.issuedAt! : Math.floor(Date.now() / 1000);
    await this.connectionsPool.query(`INSERT INTO person_application_connections(person_id,client_id) VALUES($1,$2)
      ON CONFLICT (person_id,client_id) DO UPDATE SET last_signed_in_at=now(),
        disconnected_at=CASE WHEN person_application_connections.disconnected_at IS NOT NULL
          AND to_timestamp($3) > person_application_connections.disconnected_at THEN NULL
          ELSE person_application_connections.disconnected_at END,
        version=person_application_connections.version+1
      WHERE (person_application_connections.disconnected_at IS NULL
          AND person_application_connections.last_signed_in_at < now()-make_interval(secs => $4))
        OR (person_application_connections.disconnected_at IS NOT NULL
          AND to_timestamp($3) > person_application_connections.disconnected_at)`,
    [personId, actor.client, issuedAt, refreshSeconds]);
  }

  /** Most recently active first. The cursor holds the full stored precision, so no row is skipped or repeated
   * unless an app checks in between two pages; that app is then on the first page. */
  async connections(personId: string, actor: AuthenticatedSubject, input?: unknown) {
    const { q, after } = accountConnectionQuery(input);
    const db = await this.connectionsPool.connect();
    try {
      await db.query('BEGIN');
      await this.person(db, personId, actor, 'share');
      const result = await db.query<ConnectionRow>(`SELECT c.client_id,a.name AS application_name,c.first_connected_at,
          c.last_signed_in_at,c.version,
          to_char(c.last_signed_in_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')||'_'||c.client_id AS position,
          (SELECT count(DISTINCT (r.issuer,r.sid))::int FROM peer_session_receipts r WHERE r.person_id=c.person_id
            AND r.client_id=c.client_id AND r.expires_at>clock_timestamp()
            AND NOT EXISTS(SELECT 1 FROM revoked_oidc_sessions v WHERE v.issuer=r.issuer AND v.sid=r.sid
              AND v.expires_at>clock_timestamp()
            AND (r.auth_time IS NULL OR v.ended_at>=to_timestamp(r.auth_time)))) AS session_count
        FROM person_application_connections c LEFT JOIN applications a ON a.client_id=c.client_id
        WHERE c.person_id=$1 AND c.disconnected_at IS NULL
          AND ($3::text IS NULL OR a.name ILIKE $3 ESCAPE '\\' OR c.client_id ILIKE $3 ESCAPE '\\')
          AND ($4::timestamptz IS NULL OR c.last_signed_in_at<$4::timestamptz
            OR (c.last_signed_in_at=$4::timestamptz AND c.client_id>$5::text))
        ORDER BY c.last_signed_in_at DESC, c.client_id LIMIT $2`,
      [personId, pageSize + 1, accountSessionSearch(q), after?.at ?? null, after?.clientId ?? null]);
      await this.person(db, personId, actor, 'share');
      await db.query('COMMIT');
      if (actor.expiresAt! <= Math.floor(Date.now() / 1000)) return fail(401, 'account_session_unauthorized');
      const rows = result.rows.slice(0, pageSize), more = result.rows.length > pageSize;
      return { contract: accountConnectionsContract, truncated: more, nextCursor: more ? rows.at(-1)!.position : null,
        connections: rows.map(row => ({ clientId: row.client_id, applicationName: safeApplicationName(row.application_name),
          firstConnectedAt: row.first_connected_at.toISOString(), lastSignedInAt: row.last_signed_in_at.toISOString(),
          currentSessions: row.session_count, version: row.version })) };
    } catch (error) { await db.query('ROLLBACK'); throw error; }
    finally { db.release(); }
  }

  async disconnect(personId: string, actor: AuthenticatedSubject, clientId: string, input: unknown) {
    if (typeof clientId !== 'string' || !clientPattern.test(clientId) || clientId === firstPartyClient) return fail(404, 'app_connection_not_found');
    if (!input || typeof input !== 'object' || Array.isArray(input)) return fail(400, 'invalid_app_disconnect');
    const body = input as Record<string, unknown>;
    if (Object.keys(body).length !== 1 || !Number.isSafeInteger(body.expectedVersion) || (body.expectedVersion as number) < 1) {
      return fail(400, 'invalid_app_disconnect');
    }
    const expectedVersion = body.expectedVersion as number;
    const db = await this.connectionsPool.connect();
    try {
      await db.query('BEGIN');
      // Receipt issuance locks this person FOR SHARE; the UPDATE lock fences it through commit.
      await this.person(db, personId, actor, 'update');
      const found = await db.query<{ version: number; disconnected: boolean }>(`SELECT version,disconnected_at IS NOT NULL AS disconnected
        FROM person_application_connections WHERE person_id=$1 AND client_id=$2 FOR UPDATE`, [personId, clientId]);
      const row = found.rows[0];
      if (!row) return fail(404, 'app_connection_not_found');
      // A retried request that already disconnected this version succeeds without repeating.
      if (row.disconnected && row.version === expectedVersion + 1) {
        await this.person(db, personId, actor, 'update');
        await db.query('COMMIT');
        return { contract: accountConnectionsContract, clientId, disconnected: true as const, changed: false, sessionsEnded: 0 };
      }
      if (row.disconnected) return fail(404, 'app_connection_not_found');
      if (row.version !== expectedVersion) return fail(409, 'app_connection_changed');
      const removed = await db.query<{ issuer: string; sid: string }>(`DELETE FROM peer_session_receipts
        WHERE person_id=$1 AND client_id=$2 RETURNING issuer,sid`, [personId, clientId]);
      const sessionsEnded = new Set(removed.rows.map(item => `${item.issuer} ${item.sid}`)).size;
      await db.query(`UPDATE person_application_connections SET disconnected_at=now(),version=version+1
        WHERE person_id=$1 AND client_id=$2`, [personId, clientId]);
      await endAgentPermissionsForApp(db, personId, clientId);
      await db.query(`INSERT INTO account_security_events(person_id,action,client_id,handle,receipt_count)
        VALUES($1,'app_disconnected',$2,gen_random_uuid(),$3)`, [personId, clientId, removed.rowCount ?? 0]);
      await this.person(db, personId, actor, 'update');
      await db.query('COMMIT');
      return { contract: accountConnectionsContract, clientId, disconnected: true as const, changed: true, sessionsEnded };
    } catch (error) { await db.query('ROLLBACK'); throw error; }
    finally { db.release(); }
  }
}
