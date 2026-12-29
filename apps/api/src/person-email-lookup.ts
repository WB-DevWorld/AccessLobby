import { createHmac } from 'node:crypto';
import type { Pool } from 'pg';
import type { AuthenticatedSubject } from './auth.js';
import { invitationEmail } from './email-invitations.js';
import { OperatorError, operatorContract, type OperatorStore } from './operators.js';

export const emailLookupsPerHour = 30;
const fail = (status: number, code: string): never => { throw new OperatorError(status, code); };

/**
 * PPL-001. Finds the account that signed in with a verified email address.
 *
 * AccessLobby's own database holds no address, only a keyed fingerprint. An
 * operator must already know the whole address: nothing here lists, completes
 * or shows one. Every search is recorded without the address.
 */
export class PersonEmailLookupStore {
  #key: Buffer | undefined;
  constructor(private readonly pool: Pool, private readonly operators: OperatorStore) {}

  private async fingerprint(email: string): Promise<string> {
    this.#key ??= (await this.pool.query<{ key: Buffer }>('SELECT key FROM person_email_lookup_key WHERE singleton')).rows[0]!.key;
    return createHmac('sha256', this.#key).update(email).digest('hex');
  }

  /** At a person's own verified sign-in. The caller must not let a failure here stop the sign-in. */
  async record(personId: string, actor: AuthenticatedSubject): Promise<void> {
    const email = invitationEmail(actor.verifiedEmail);
    if (!email) return;
    const fingerprint = await this.fingerprint(email);
    if ((await this.pool.query('SELECT 1 FROM person_email_lookups WHERE person_id=$1 AND fingerprint=$2', [personId, fingerprint])).rowCount) return;
    const db = await this.pool.connect();
    try {
      await db.query('BEGIN');
      await db.query("SET LOCAL statement_timeout='2000ms'");
      // The sign-in service lets one account hold an address, so an older holder has given it up.
      await db.query('DELETE FROM person_email_lookups WHERE fingerprint=$1 AND person_id<>$2', [fingerprint, personId]);
      await db.query(`INSERT INTO person_email_lookups(person_id,fingerprint) VALUES($1,$2)
        ON CONFLICT (person_id) DO UPDATE SET fingerprint=EXCLUDED.fingerprint,updated_at=clock_timestamp()`, [personId, fingerprint]);
      // NOTE-002: emails a person asked for follow them to a new address, and leave whoever had it before.
      await db.query('DELETE FROM application_request_emails WHERE email=$1 AND person_id<>$2', [email, personId]);
      await db.query('UPDATE application_request_emails SET email=$1,failed_at=NULL,attempts=0 WHERE person_id=$2 AND email<>$1', [email, personId]);
      await db.query('COMMIT');
    } catch (error) { await db.query('ROLLBACK').catch(() => {}); throw error; }
    finally { db.release(); }
  }

  /** Identity operators only, with the whole address in the body so that it reaches no address bar or log. */
  async find(operatorId: string, input: unknown, auth?: AuthenticatedSubject) {
    await this.operators.require(operatorId, 'people');
    const body = input && typeof input === 'object' && !Array.isArray(input) ? input as Record<string, unknown> : {};
    const email = invitationEmail(body.email);
    if (!email || Object.keys(body).length !== 1) return fail(400, 'invalid_person_email');
    const fingerprint = await this.fingerprint(email);
    return this.operators.read(operatorId, async db => {
      // One operator's searches wait for each other, so the limit cannot be passed by sending many at once.
      await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`person-email-lookup:${operatorId.toLowerCase()}`]);
      const used = await db.query<{ count: number }>(`SELECT count(*)::int AS count FROM operator_audit_events
        WHERE action='person.email_lookup' AND actor_person_id=$1 AND occurred_at>now()-interval '1 hour'`, [operatorId]);
      if (used.rows[0]!.count >= emailLookupsPerHour) return fail(429, 'person_email_lookup_limit');
      const personId = (await db.query<{ person_id: string }>('SELECT person_id FROM person_email_lookups WHERE fingerprint=$1', [fingerprint])).rows[0]?.person_id ?? null;
      await db.query(`INSERT INTO operator_audit_events(actor_person_id,action,target_type,target_id,reference)
        VALUES($1,'person.email_lookup',$2,$3,'operator-console')`, [operatorId, personId ? 'person' : 'person_search', personId ?? 'no_match']);
      return { contract: operatorContract, personId };
    }, auth);
  }
}
