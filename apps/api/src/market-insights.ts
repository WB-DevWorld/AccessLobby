import type { Pool } from 'pg';
import type { AuthenticatedSubject } from './auth.js';
import { insightsMinimum, insightsPeriodDays, insightTotal } from './application-insights.js';
import { lockApplicationManager, managedApplicationPredicate } from './application-managers.js';
import { authenticateApplicationOwnerRead, lockApplicationOwnerReadClient } from './application-owner-read.js';
import { ApplicationError } from './applications.js';
import { validId } from './organizations.js';

export const marketInsightsContract = 'accesslobby.market-insights.v0.1' as const;
/** A market figure needs people from at least this many owners besides the reader's own. */
export const marketMinimumOwners = 5;
/** No single owner may bring more than this part of the people behind a figure. */
export const marketMaximumOwnerShare = 0.5;
export const marketRounding = 10;

export interface MarketCount { people: number; owners: number; largestOwner: number }
/** Null when a figure would rest on too few owners, on mostly one owner, or on fewer people than it is rounded to. */
export function marketFigure(count: MarketCount): number | null {
  return count.owners >= marketMinimumOwners && count.people >= marketRounding && count.largestOwner <= count.people * marketMaximumOwnerShare
    ? Math.round(count.people / marketRounding) * marketRounding : null;
}
/** Of the people seen, the part who had signed in before the period: to the nearest 5 per cent. */
const share = (returned: number, seen: number) => Math.round((returned / seen) * 20) * 5;

const figures = ['joined', 'joinedBefore', 'seen', 'returned'] as const;
type Figure = typeof figures[number];

/**
 * INS-002. How apps of other owners are doing together, next to the reader's
 * own app. Counted when asked from the connections AccessLobby already keeps;
 * nothing new is recorded and no person, app or owner is ever named. The
 * reader's own apps are left out, so subtracting them reveals nothing.
 */
export class MarketInsightsStore {
  constructor(private readonly pool: Pool) {}

  async detail(manager: string, appId: string, actor: AuthenticatedSubject) {
    if (!validId(manager) || !validId(appId)) throw new ApplicationError(404, 'application_not_found');
    const db = await this.pool.connect();
    try {
      await db.query('BEGIN');
      await db.query("SET LOCAL statement_timeout='5000ms'");
      await lockApplicationOwnerReadClient(db, actor);
      const app = (await db.query<{ id: string; client_id: string; name: string; activated_at: Date | null; owner_person_id: string; owner_organization_id: string | null }>(
        `SELECT id,client_id,name,activated_at,owner_person_id,owner_organization_id FROM applications
          WHERE id=$1 AND ${managedApplicationPredicate('applications', '$2')} FOR SHARE`, [appId, manager])).rows[0];
      if (!app || !await lockApplicationManager(db, app, manager)) throw new ApplicationError(404, 'application_not_found');
      await authenticateApplicationOwnerRead(db, manager, actor);
      if (!app.activated_at) throw new ApplicationError(409, 'application_insights_unavailable');
      const rows = (await db.query<{ own: boolean; figure: Figure; people: number; owners: number; largest: number; counted_at: Date }>(`WITH period AS (
          SELECT now() AS ends,now()-make_interval(days => $2) AS starts,now()-make_interval(days => 2*$2) AS before),
        used AS (SELECT c.person_id,c.client_id=$1 AS own,coalesce(a.owner_organization_id,a.owner_person_id) AS owner,f.figure
          FROM person_application_connections c JOIN persons p ON p.id=c.person_id AND p.status='active'
          JOIN applications a ON a.client_id=c.client_id AND a.client_id<>'accesslobby-web' AND (a.client_id=$1 OR (a.status='active' AND a.trust_class='first_party'
            -- Every app the reader manages, not only this one, is kept out of the market.
            AND NOT ${managedApplicationPredicate('a', '$3')} AND (a.owner_organization_id IS DISTINCT FROM $4::uuid OR (a.owner_organization_id IS NULL AND a.owner_person_id<>$5))))
          CROSS JOIN period t
          CROSS JOIN LATERAL (VALUES ('joined',c.first_connected_at>=t.starts),('joinedBefore',c.first_connected_at>=t.before AND c.first_connected_at<t.starts),
            ('seen',c.last_signed_in_at>=t.starts),('returned',c.last_signed_in_at>=t.starts AND c.first_connected_at<t.starts)) f(figure,counts)
          WHERE f.counts),
        by_owner AS (SELECT own,figure,owner,count(DISTINCT person_id)::int AS people FROM used GROUP BY own,figure,owner)
        SELECT u.own,u.figure,count(DISTINCT u.person_id)::int AS people,count(DISTINCT u.owner)::int AS owners,
          (SELECT max(b.people) FROM by_owner b WHERE b.own=u.own AND b.figure=u.figure) AS largest,now() AS counted_at
        FROM used u GROUP BY u.own,u.figure`, [app.client_id, insightsPeriodDays, manager, app.owner_organization_id, app.owner_person_id])).rows;
      const countedAt = (await db.query<{ at: Date }>('SELECT now() AS at')).rows[0]!.at;
      await authenticateApplicationOwnerRead(db, manager, actor);
      await db.query('COMMIT');
      const count = (own: boolean, figure: Figure): MarketCount => {
        const row = rows.find(item => item.own === own && item.figure === figure);
        return { people: row?.people ?? 0, owners: row?.owners ?? 0, largestOwner: row?.largest ?? 0 };
      };
      const market = Object.fromEntries(figures.map(figure => [figure, marketFigure(count(false, figure))])) as Record<Figure, number | null>;
      const own = Object.fromEntries(figures.map(figure => [figure, insightTotal(count(true, figure).people).value])) as Record<Figure, number | null>;
      return { contract: marketInsightsContract, application: { id: app.id, name: app.name }, countedAt: countedAt.toISOString(),
        periodDays: insightsPeriodDays, minimum: insightsMinimum, minimumOwners: marketMinimumOwners, rounding: marketRounding,
        market: { joined: market.joined, joinedBefore: market.joinedBefore, seen: market.seen,
          returnedShare: market.seen !== null && market.returned !== null ? share(count(false, 'returned').people, count(false, 'seen').people) : null },
        own: { joined: own.joined, joinedBefore: own.joinedBefore, seen: own.seen,
          // Rounded like the market's, and only where neither number behind it is hidden or empty.
          returnedShare: own.seen && own.returned ? share(own.returned, own.seen) : null } };
    } catch (error) { await db.query('ROLLBACK').catch(() => {}); throw error; }
    finally { db.release(); }
  }
}
