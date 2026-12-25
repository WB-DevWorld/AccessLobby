import type { Pool } from 'pg';
import type { AuthenticatedSubject } from './auth.js';
import { lockApplicationManager, managedApplicationPredicate } from './application-managers.js';
import { authenticateApplicationOwnerRead, lockApplicationOwnerReadClient } from './application-owner-read.js';
import { ApplicationError } from './applications.js';
import { readDirectoryVisibility } from './directory-visibility.js';
import { insightTotal, insightsMinimum, insightsPeriodDays } from './insight-totals.js';
import { validId } from './organizations.js';

export const applicationInsightsContract = 'accesslobby.application-insights.v0.1' as const;

interface CountRow { connected: number; joined: number; joined_before: number; seen: number; returned: number; counted_at: Date }

/**
 * INS-001. How many people use an app, for the people who manage it.
 *
 * Counted from the connections AccessLobby already keeps for each person's own
 * "Connected apps" list. It collects nothing new, returns no person, and hides
 * small numbers. "Seen" means the app checked the person with AccessLobby; what
 * they did inside the app is the app's own data and is not known here.
 * `directory` adds how often its listing was shown and opened (INS-003).
 */
export class ApplicationInsightsStore {
  constructor(private readonly pool: Pool) {}

  async detail(manager: string, appId: string, actor: AuthenticatedSubject) {
    if (!validId(manager) || !validId(appId)) throw new ApplicationError(404, 'application_not_found');
    const db = await this.pool.connect();
    try {
      await db.query('BEGIN');
      await db.query("SET LOCAL statement_timeout='5000ms'");
      await lockApplicationOwnerReadClient(db, actor);
      const app = (await db.query<{ id: string; client_id: string; name: string; status: string; activated_at: Date | null;
        owner_person_id: string; owner_organization_id: string | null; listed: boolean }>(`SELECT id,client_id,name,status,activated_at,owner_person_id,owner_organization_id,
          EXISTS (SELECT 1 FROM application_directory_entries e WHERE e.application_id=applications.id AND e.listed) AS listed
        FROM applications WHERE id=$1 AND ${managedApplicationPredicate('applications', '$2')} FOR SHARE`, [appId, manager])).rows[0];
      if (!app || !await lockApplicationManager(db, app, manager)) throw new ApplicationError(404, 'application_not_found');
      await authenticateApplicationOwnerRead(db, manager, actor);
      if (!app.activated_at) throw new ApplicationError(409, 'application_insights_unavailable');
      const row = (await db.query<CountRow>(`WITH period AS (SELECT now() AS ends, now()-make_interval(days => $2) AS starts,
          now()-make_interval(days => 2*$2) AS before)
        SELECT count(*) FILTER (WHERE c.disconnected_at IS NULL)::int AS connected,
          count(*) FILTER (WHERE c.first_connected_at>=t.starts)::int AS joined,
          count(*) FILTER (WHERE c.first_connected_at>=t.before AND c.first_connected_at<t.starts)::int AS joined_before,
          count(*) FILTER (WHERE c.last_signed_in_at>=t.starts)::int AS seen,
          count(*) FILTER (WHERE c.last_signed_in_at>=t.starts AND c.first_connected_at<t.starts)::int AS returned,
          (SELECT ends FROM period) AS counted_at
        FROM person_application_connections c JOIN persons p ON p.id=c.person_id AND p.status='active' CROSS JOIN period t
        WHERE c.client_id=$1`, [app.client_id, insightsPeriodDays])).rows[0]!;
      const visibility = await readDirectoryVisibility(db, 'app', app.id);
      await authenticateApplicationOwnerRead(db, manager, actor);
      await db.query('COMMIT');
      return { contract: applicationInsightsContract, application: { id: app.id, name: app.name },
        countedAt: row.counted_at.toISOString(), periodDays: insightsPeriodDays, minimum: insightsMinimum,
        totals: { connected: insightTotal(row.connected), joined: insightTotal(row.joined),
          joinedBefore: insightTotal(row.joined_before), seen: insightTotal(row.seen), returned: insightTotal(row.returned) },
        directory: { listed: app.listed, ...visibility } };
    } catch (error) { await db.query('ROLLBACK').catch(() => {}); throw error; }
    finally { db.release(); }
  }
}
