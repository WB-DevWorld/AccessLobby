import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type Provider from 'oidc-provider';
import { stateHash } from './external-sign-in-state.js';

/** Call in the same transaction that records a withdrawal, so the notice is never lost. */
export async function requestAppSignOut(db: PoolClient, personId: string, applicationId: string): Promise<void> {
  await db.query('INSERT INTO external_session_endings(id,person_id,application_id) VALUES($1,$2,$3)', [randomUUID(), personId, applicationId]);
}

interface EndingRow { id_hash: string; person_id: string; client_id: string; sid: string | null }
const firstRetryMs = 30_000, longestRetryMs = 60 * 60 * 1000;
/** Notices sent to one app in one pass. The service makes a pass every few seconds. */
export const noticesPerApp = 20;

/** EXT-001: tells outside apps that a sign-in ended (PRV-001 rule 8).
 *
 * Access stops without this: permission, account state and AccessLobby's own
 * session are read live. This makes the app end its session too. */
export class ExternalSessionEndings {
  private readonly waiting = new Map<string, { until: number; delay: number }>();

  constructor(private readonly pool: Pool, private readonly provider: Provider) {}

  /** Remembers which browser session here belongs to an AccessLobby session. */
  async link(accessLobbySession: string, sessionUid: string): Promise<void> {
    await this.pool.query(`INSERT INTO external_sign_in_state(model,id_hash,payload,uid_hash,expires_at)
      VALUES('AccessLobbySession',$1,'{}',$2,clock_timestamp()+interval '12 hours')
      ON CONFLICT (model,id_hash) DO UPDATE SET uid_hash=EXCLUDED.uid_hash,expires_at=EXCLUDED.expires_at`, [accessLobbySession, stateHash(sessionUid)]);
  }

  async accessLobbySignedOut(accessLobbySession: string): Promise<void> {
    await this.pool.query(`INSERT INTO external_session_endings(id,session_hash) SELECT $1,s.id_hash FROM external_sign_in_state l
      JOIN external_sign_in_state s ON s.model='Session' AND s.uid_hash=l.uid_hash
      WHERE l.model='AccessLobbySession' AND l.id_hash=$2`, [randomUUID(), accessLobbySession]);
  }

  /** A newer sign-in must not be ended by an older request. */
  async signedInAgain(personId: string, applicationId: string): Promise<void> {
    await this.pool.query('DELETE FROM external_session_endings WHERE person_id=$1 AND application_id=$2', [personId, applicationId]);
  }

  /** One pass. The service repeats it every few seconds. An app that does not
   * answer is tried again, less and less often, until the session would have expired. */
  async run(now = Date.now()): Promise<{ told: number; failed: number }> {
    // Notices that wait for another try are left out, and one app fills at most a
    // part of a pass. So an app that never answers cannot hold up the others.
    const resting = [...this.waiting].filter(([, wait]) => wait.until > now).map(([key]) => key);
    const due = (await this.pool.query<EndingRow>(`SELECT id_hash,person_id,client_id,sid FROM (
      SELECT s.id_hash,s.payload->>'accountId' AS person_id,a.key AS client_id,a.value->>'sid' AS sid,s.expires_at,
        row_number() OVER (PARTITION BY a.key ORDER BY s.expires_at,s.id_hash) AS place
      FROM external_sign_in_state s CROSS JOIN LATERAL jsonb_each(s.payload->'authorizations') a
      LEFT JOIN persons p ON p.id=(s.payload->>'accountId')::uuid LEFT JOIN applications app ON app.client_id=a.key
      WHERE s.model='Session' AND s.expires_at>clock_timestamp() AND jsonb_typeof(s.payload->'authorizations')='object'
        AND s.id_hash||':'||a.key<>ALL($1::text[]) AND (
        p.status IS DISTINCT FROM 'active' OR p.session_not_before>(s.payload->>'loginTs')::bigint
        OR EXISTS(SELECT 1 FROM external_session_endings e WHERE e.session_hash=s.id_hash OR (e.person_id=p.id AND e.application_id=app.id)))) due
      WHERE place<=$2 ORDER BY place,expires_at LIMIT 200`, [resting, noticesPerApp])).rows;
    let told = 0, failed = 0;
    await Promise.all(due.map(async row => {
      const key = `${row.id_hash}:${row.client_id}`, wait = this.waiting.get(key);
      try {
        // An app that is suspended or gave no address has nobody to tell.
        const client = await this.provider.Client.find(row.client_id) as unknown as
          { backchannelLogoutUri?: string; backchannelLogout(accountId: string, sid: string): Promise<void> } | undefined;
        if (client?.backchannelLogoutUri && row.sid) { await client.backchannelLogout(row.person_id, row.sid); told++; }
        // The session number is compared, so a newer session of the same app stays.
        await this.pool.query(`UPDATE external_sign_in_state SET payload=payload #- ARRAY['authorizations',$2]
          WHERE model='Session' AND id_hash=$1 AND payload#>>ARRAY['authorizations',$2,'sid'] IS NOT DISTINCT FROM $3`, [row.id_hash, row.client_id, row.sid]);
        this.waiting.delete(key);
      } catch {
        failed++;
        const delay = Math.min(wait ? wait.delay * 2 : firstRetryMs, longestRetryMs);
        this.waiting.set(key, { until: now + delay, delay });
      }
    }));
    // A request is finished when no session it names still lists the app.
    await this.pool.query(`DELETE FROM external_session_endings e WHERE NOT EXISTS (SELECT 1 FROM external_sign_in_state s
      LEFT JOIN applications app ON app.id=e.application_id WHERE s.model='Session' AND s.expires_at>clock_timestamp() AND (
        (e.session_hash=s.id_hash AND jsonb_typeof(s.payload->'authorizations')='object' AND s.payload->'authorizations'<>'{}'::jsonb)
        OR (s.payload->>'accountId'=e.person_id::text AND s.payload->'authorizations' ? app.client_id)))`);
    for (const [key, wait] of this.waiting) if (wait.until < now - longestRetryMs) this.waiting.delete(key);
    if (told || failed) console.info(JSON.stringify({ event: 'external.sign_outs_sent', told, failed }));
    return { told, failed };
  }
}
