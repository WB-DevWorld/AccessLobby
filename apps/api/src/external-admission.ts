import type { Pool } from 'pg';
import { validId } from './organizations.js';

/** What the outside sign-in service needs to know about an app. */
export interface ExternalClient { applicationId: string; clientId: string; redirectUri: string; logoutUri: string; backchannelLogoutUri: string | null }

/** An outside app that may sign people in: active, external, and still owned by
 * an active organization. Migration 004 refuses an active external app, so no
 * app qualifies until a later, owner-approved migration changes that. */
const usable = "a.status='active' AND a.trust_class='external' AND o.status='active'";

export class ExternalAdmission {
  constructor(private readonly pool: Pool) {}

  async client(clientId: string): Promise<ExternalClient | undefined> {
    return (await this.pool.query<ExternalClient>(`SELECT a.id AS "applicationId",a.client_id AS "clientId",a.redirect_uri AS "redirectUri",
      a.logout_uri AS "logoutUri",a.backchannel_logout_uri AS "backchannelLogoutUri"
      FROM applications a JOIN organizations o ON o.id=a.owner_organization_id
      WHERE a.client_id=$1 AND ${usable}`, [clientId])).rows[0];
  }

  /** Same entry rule as AccessLobby's own apps (ADR 033): an open app admits
   * anyone while its sign-up is open, and members after that; otherwise the
   * person needs a current grant. `join` records the person as a member. */
  async admit(personId: string, applicationId: string, join: boolean): Promise<boolean> {
    if (!validId(personId) || !validId(applicationId)) return false;
    const db = await this.pool.connect();
    try {
      await db.query('BEGIN');
      await db.query("SET LOCAL statement_timeout='5000ms'");
      const app = (await db.query<{ admission: string; signup_open: boolean }>(`SELECT a.admission,a.signup_open
        FROM applications a JOIN organizations o ON o.id=a.owner_organization_id WHERE a.id=$1 AND ${usable} FOR SHARE OF a,o`, [applicationId])).rows[0];
      const person = (await db.query<{ status: string }>('SELECT status FROM persons WHERE id=$1 FOR SHARE', [personId])).rows[0];
      const granted = (await db.query(`SELECT 1 FROM application_grants WHERE application_id=$1 AND person_id=$2 AND status='active'
        AND (expires_at IS NULL OR expires_at>clock_timestamp())`, [applicationId, personId])).rowCount;
      const member = (await db.query('SELECT 1 FROM application_members WHERE application_id=$1 AND person_id=$2', [applicationId, personId])).rowCount;
      const admitted = !!app && person?.status === 'active' &&
        (app.admission === 'grant_required' ? !!granted : app.signup_open || !!member);
      if (admitted && join && !member) {
        await db.query(`INSERT INTO application_members(application_id,person_id) VALUES($1,$2)
          ON CONFLICT (application_id,person_id) DO NOTHING`, [applicationId, personId]);
      }
      await db.query('COMMIT');
      return admitted;
    } catch (error) { await db.query('ROLLBACK').catch(() => {}); throw error; }
    finally { db.release(); }
  }

  /** The person is active and was not signed out everywhere after `signedInAt`. */
  async personCurrent(personId: string, signedInAt: number | undefined): Promise<boolean> {
    if (!validId(personId)) return false;
    const row = (await this.pool.query<{ status: string; session_not_before: string }>(
      'SELECT status,session_not_before FROM persons WHERE id=$1', [personId])).rows[0];
    return row?.status === 'active' && (signedInAt === undefined || signedInAt >= Number(row.session_not_before));
  }
}
