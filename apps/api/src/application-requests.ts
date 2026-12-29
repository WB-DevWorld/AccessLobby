import type { Pool, PoolClient } from 'pg';
import { managedApplicationPredicate } from './application-managers.js';
import { authenticateApplicationOwnerRead, lockApplicationOwnerReadClient } from './application-owner-read.js';
import { waitingEntryRequest } from './application-entry-requests.js';
import { ApplicationError } from './applications.js';
import type { AuthenticatedSubject } from './auth.js';
import { invitationEmail } from './email-invitations.js';
import { machineIdentityState } from './machine-identities.js';
import { validId } from './organizations.js';

/**
 * NOTE-002. Everything that waits for a yes or a no from the person who
 * manages an app, in one place: people who asked to be let in (ENT-001), and
 * services and AI agents of other owners (MID-003). The same person may ask
 * for an email about new ones; only then does AccessLobby keep their address.
 */
export const applicationRequestsContract = 'accesslobby.application-requests.v0.1' as const;
const listLimit = 100;
const fail = (status: number, code: string): never => { throw new ApplicationError(status, code); };

/** Requests the person `person` may answer, one row each. `person` is a parameter or a column. Their own do not count. */
export const answerableRequests = (person: string) => `SELECT a.id AS application_id,a.name,'person' AS kind,r.requested_at
    FROM application_entry_requests r JOIN applications a ON a.id=r.application_id JOIN persons p ON p.id=r.person_id
    WHERE a.status='active' AND a.trust_class='first_party' AND a.admission='grant_required' AND p.status='active'
      AND r.person_id<>${person} AND ${managedApplicationPredicate('a', person)} AND ${waitingEntryRequest}
  UNION ALL SELECT a.id,a.name,'service',g.requested_at
    FROM machine_app_permissions g JOIN applications a ON a.id=g.application_id JOIN machine_identities m ON m.id=g.machine_identity_id
    WHERE g.status='requested' AND a.status='active' AND a.trust_class='first_party' AND g.requested_by<>${person}
      AND ${managedApplicationPredicate('a', person)} AND (${machineIdentityState}) IN ('approved','no_app_available')`;

/** Whether the person has any app to answer for. A suspended organization still counts, so a pause does not lose the choice. */
export const hasApplications = (person: string) => `EXISTS(SELECT 1 FROM applications a WHERE a.status<>'cancelled' AND NOT a.test_only
  AND (a.owner_organization_id IS NULL AND a.owner_person_id=${person} OR EXISTS(SELECT 1 FROM organization_memberships m
    WHERE m.organization_id=a.owner_organization_id AND m.person_id=${person} AND m.status='active' AND m.role IN ('owner','administrator'))))`;

export class ApplicationRequestStore {
  constructor(private readonly pool: Pool) {}

  private async transaction<T>(personId: string, actor: AuthenticatedSubject, work: (db: PoolClient) => Promise<T>): Promise<T> {
    if (!validId(personId)) return fail(401, 'session_ended');
    const db = await this.pool.connect();
    try {
      await db.query('BEGIN');
      await db.query("SET LOCAL statement_timeout='5000ms'");
      await lockApplicationOwnerReadClient(db, actor);
      await authenticateApplicationOwnerRead(db, personId, actor);
      const result = await work(db);
      await authenticateApplicationOwnerRead(db, personId, actor);
      await db.query('COMMIT');
      return result;
    } catch (error) { await db.query('ROLLBACK').catch(() => {}); throw error; }
    finally { db.release(); }
  }

  private async view(db: PoolClient, personId: string) {
    const rows = (await db.query<{ application_id: string; name: string; people: number; services: number; oldest: Date }>(
      `SELECT application_id,name,count(*) FILTER (WHERE kind='person')::int AS people,count(*) FILTER (WHERE kind='service')::int AS services,
          min(requested_at) AS oldest FROM (${answerableRequests('$1')}) q
        GROUP BY application_id,name ORDER BY oldest,application_id LIMIT $2`, [personId, listLimit + 1])).rows;
    const facts = (await db.query<{ manages: boolean; mail: boolean }>(`SELECT ${hasApplications('$1')} AS manages,
      EXISTS(SELECT 1 FROM mail_worker_status WHERE state<>'not_set_up') AS mail`, [personId])).rows[0]!;
    const choice = (await db.query<{ email: string; failed_at: Date | null }>('SELECT email,failed_at FROM application_request_emails WHERE person_id=$1', [personId])).rows[0];
    return { contract: applicationRequestsContract, truncated: rows.length > listLimit,
      applications: rows.slice(0, listLimit).map(row => ({ id: row.application_id, name: row.name, people: row.people, services: row.services,
        oldestAt: row.oldest.toISOString() })),
      /** `sending` is false while this deployment has no mail account. */
      email: { available: facts.manages, sending: facts.mail, address: choice?.email ?? null, failedAt: choice?.failed_at?.toISOString() ?? null } };
  }

  list(personId: string, actor: AuthenticatedSubject) {
    return this.transaction(personId, actor, db => this.view(db, personId));
  }

  /** Body `{ "on": true | false }`. The address is the confirmed one of this sign-in, so nobody can enter someone else's. */
  async setEmail(personId: string, input: unknown, actor: AuthenticatedSubject) {
    const body = input && typeof input === 'object' && !Array.isArray(input) ? input as Record<string, unknown> : {};
    if (Object.keys(body).join() !== 'on' || typeof body.on !== 'boolean') return fail(400, 'invalid_request_email');
    return this.transaction(personId, actor, async db => {
      if (!body.on) {
        await db.query('DELETE FROM application_request_emails WHERE person_id=$1', [personId]);
        return this.view(db, personId);
      }
      const email = invitationEmail(actor.verifiedEmail);
      if (!email) return fail(409, 'confirmed_email_required');
      if (!(await db.query<{ manages: boolean }>(`SELECT ${hasApplications('$1')} AS manages`, [personId])).rows[0]!.manages) return fail(409, 'no_managed_application');
      // What waits already is on the page the person is looking at, so only later requests are mailed.
      await db.query(`INSERT INTO application_request_emails(person_id,email) VALUES($1,$2) ON CONFLICT (person_id) DO UPDATE
        SET email=EXCLUDED.email,failed_at=NULL,attempts=0,try_after=clock_timestamp(),notified_through=clock_timestamp()
        WHERE application_request_emails.email<>EXCLUDED.email OR application_request_emails.failed_at IS NOT NULL`, [personId, email]);
      return this.view(db, personId);
    });
  }
}
