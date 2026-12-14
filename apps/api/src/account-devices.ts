import type { Pool } from 'pg';
import type { AuthenticatedSubject } from './auth.js';
import { AccountSessionsStore } from './account-sessions.js';
import { recordSessionRevocations } from './logout.js';
import { OperatorError } from './operators.js';

export const accountDevicesContract = 'accesslobby.account-devices.v0.1' as const;

/**
 * SES-006. Ends every sign-in of this person except the one making the request.
 *
 * Sign-ins known from recorded app sessions get the ordinary ended-session
 * marker and lose their receipts, so apps notice at their next check. A device
 * AccessLobby has no record of is covered by the cutoff: its sign-in is older
 * than not_before, and refreshing or silently reusing it keeps the old sign-in
 * time, so only typing the password again gets back in. Keycloak's own session
 * on the other device is ended by the website with the person's token (SES-007);
 * this API holds no credential for it.
 */
export class AccountDevicesStore extends AccountSessionsStore {
  constructor(private readonly devicesPool: Pool) { super(devicesPool); }

  async endOthers(personId: string, actor: AuthenticatedSubject, input: unknown) {
    if (input !== undefined && input !== null && (typeof input !== 'object' || Array.isArray(input) || Object.keys(input).length)) {
      throw new OperatorError(400, 'invalid_other_devices_end');
    }
    const db = await this.devicesPool.connect();
    try {
      await db.query('BEGIN');
      await db.query("SET LOCAL statement_timeout='5000ms'");
      // Receipt issuance locks this person FOR SHARE; the UPDATE lock fences it,
      // and a second request from another device, through commit.
      await this.person(db, personId, actor, 'update');
      const removed = await db.query<{ issuer: string; sid: string }>(`DELETE FROM peer_session_receipts
        WHERE person_id=$1 AND NOT (issuer=$2 AND sid=$3) RETURNING issuer,sid`, [personId, actor.issuer, actor.sid]);
      await recordSessionRevocations(db, removed.rows);
      // The cutoff is the next whole second, like the person cutoff: a sign-in
      // made in this same second on another device has to be repeated.
      await db.query(`INSERT INTO person_device_cutoffs(person_id,not_before,kept_issuer,kept_sid)
        VALUES($1,floor(extract(epoch FROM clock_timestamp()))::bigint+1,$2,$3)
        ON CONFLICT (person_id) DO UPDATE SET not_before=GREATEST(person_device_cutoffs.not_before,EXCLUDED.not_before),
          kept_issuer=EXCLUDED.kept_issuer,kept_sid=EXCLUDED.kept_sid,updated_at=now()`, [personId, actor.issuer, actor.sid]);
      await db.query(`INSERT INTO account_security_events(person_id,action,client_id,handle,receipt_count)
        VALUES($1,'other_devices_signed_out','accesslobby-web',gen_random_uuid(),$2)`, [personId, removed.rowCount ?? 0]);
      await this.person(db, personId, actor, 'update');
      await db.query('COMMIT');
      return { contract: accountDevicesContract, othersEnded: true as const, receiptCount: removed.rowCount ?? 0 };
    } catch (error) { await db.query('ROLLBACK'); throw error; }
    finally { db.release(); }
  }
}
