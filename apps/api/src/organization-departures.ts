import type { PoolClient } from 'pg';
import type { AuthenticatedSubject } from './auth.js';
import { authorityNoticesEnabled } from './authority-notice-delivery.js';
import { OrganizationError, validId, type OrganizationStore } from './organizations.js';

/**
 * LEAVE-001: one press ends a membership, what the company let the person do in
 * apps, and their entry to the company's own apps. Afterwards each app is shown
 * as closed, waiting or cannot confirm. "Closed" is said only when AccessLobby
 * can show it: the app accepted the notice, or it asks AccessLobby about every
 * session and would by now have been told that this one is over.
 */
export const organizationDeparturesContract = 'accesslobby.organization-departures.v0.1' as const;
/** An app that follows sessions asks every 30 s and may work 90 s without an answer (peer-session contract). */
export const sessionCheckSeconds = 120;
const shown = 25;
export type DepartureState = 'closed' | 'waiting' | 'cannot_confirm';
export type DepartureProof = 'app_told' | 'telling_app' | 'sessions_refused' | 'sessions_ending' | 'given_again' | 'app_not_reached' | 'entry_refused' | 'app_decides';

type AppRow = { departure_id: string; application_id: string; name: string; entry_ended: boolean; access_ended: boolean; open_sessions: number;
  delivery: 'pending' | 'delivered' | 'refused' | 'escalated' | null; delivered_at: Date | null; entry_again: boolean };

export function departureProof(row: Pick<AppRow, 'entry_ended' | 'open_sessions' | 'delivery' | 'delivered_at' | 'entry_again'>, endedAt: Date,
  now: number, notices: boolean): { state: DepartureState; proof: DepartureProof; at: string | null } {
  if (row.entry_again) return { state: 'cannot_confirm', proof: 'given_again', at: null };
  if (row.delivery === 'delivered') return { state: 'closed', proof: 'app_told', at: row.delivered_at!.toISOString() };
  if (row.entry_ended && row.open_sessions > 0) {
    const by = endedAt.getTime() + sessionCheckSeconds * 1000;
    return by <= now ? { state: 'closed', proof: 'sessions_refused', at: new Date(by).toISOString() } : { state: 'waiting', proof: 'sessions_ending', at: null };
  }
  if (row.delivery === 'pending' && notices) return { state: 'waiting', proof: 'telling_app', at: null };
  if (row.delivery !== null) return { state: 'cannot_confirm', proof: 'app_not_reached', at: null };
  return { state: 'cannot_confirm', proof: row.entry_ended ? 'entry_refused' : 'app_decides', at: null };
}

/** Called by every writer that ends a membership, after it has ended it and in
 * the same transaction. The database has by then ended the person's access
 * through the company; this ends their entry to the company's own apps. */
export async function recordDeparture(db: PoolClient, orgId: string, actor: string, target: string, reason: 'left' | 'removed'): Promise<void> {
  const revoked = (await db.query<{ application_id: string }>(`UPDATE application_grants g SET status='revoked',revoked_at=now()
    FROM applications a WHERE a.id=g.application_id AND a.owner_organization_id=$1 AND g.person_id=$2 AND g.status='active'
    RETURNING g.application_id`, [orgId, target])).rows.map(row => row.application_id).sort();
  if (revoked.length) await db.query(`INSERT INTO application_events(application_id,actor_person_id,target_person_id,action)
    SELECT id,$2,$3,'application.revoked' FROM unnest($1::uuid[]) AS ended(id)`, [revoked, actor, target]);
  const departure = (await db.query<{ id: string }>(`INSERT INTO organization_departures(organization_id,person_id,reason) VALUES($1,$2,$3) RETURNING id`,
    [orgId, target, reason])).rows[0]!.id;
  // now() is the start of this transaction, so only what it ended itself is counted.
  await db.query(`WITH ended AS (
      SELECT DISTINCT i.application_id FROM organization_assignments s JOIN organization_membership_periods t ON t.id=s.term_id
        JOIN organization_installations i ON i.id=s.installation_id
      WHERE s.organization_id=$2 AND t.person_id=$3 AND s.ended_at>=now()),
    used AS (
      SELECT a.id,count(r.receipt_hash)::int AS sessions FROM applications a
        LEFT JOIN peer_session_receipts r ON r.client_id=a.client_id AND r.person_id=$3 AND r.expires_at>now()
      WHERE a.status='active' AND (a.id=ANY($4::uuid[]) OR a.id IN (SELECT application_id FROM ended)
        OR a.owner_organization_id=$2 AND EXISTS (SELECT 1 FROM application_members m WHERE m.application_id=a.id AND m.person_id=$3))
      GROUP BY a.id)
    INSERT INTO organization_departure_apps(departure_id,application_id,entry_ended,access_ended,open_sessions,notice_event_id)
    SELECT $1,u.id,u.id=ANY($4::uuid[]),u.id IN (SELECT application_id FROM ended),u.sessions,
      (SELECT e.id FROM authority_event_deliveries d JOIN authority_events e ON e.id=d.event_id
        WHERE d.application_id=u.id AND e.person_id=$3 AND e.recorded_at>=now() ORDER BY e.recorded_at DESC,e.id LIMIT 1)
    FROM used u`, [departure, orgId, target, revoked]);
}

export class OrganizationDepartureStore {
  constructor(private readonly organizations: OrganizationStore, private readonly notices = authorityNoticesEnabled()) {}

  /** For owners and administrators: the latest departures, or one person's latest. */
  async list(actor: string, orgId: string, query: unknown, auth?: AuthenticatedSubject) {
    const { person, ...rest } = (query ?? {}) as Record<string, unknown>;
    if (Object.keys(rest).length || person !== undefined && !validId(person)) throw new OrganizationError(400, 'invalid_departure_query');
    return this.organizations.readWorkspace(actor, orgId, true, auth, async db => {
      const rows = (await db.query<{ id: string; person_id: string; reason: 'left' | 'removed'; ended_at: Date; member_again: boolean }>(`SELECT d.id,d.person_id,d.reason,d.ended_at,
          EXISTS (SELECT 1 FROM organization_memberships m WHERE m.organization_id=d.organization_id AND m.person_id=d.person_id AND m.status='active') AS member_again
        FROM organization_departures d WHERE d.organization_id=$1 AND ($2::uuid IS NULL OR d.person_id=$2) ORDER BY d.ended_at DESC,d.id LIMIT $3`,
      [orgId, person ?? null, person ? 1 : shown])).rows;
      const apps = (await db.query<AppRow>(`SELECT x.departure_id,x.application_id,a.name,x.entry_ended,x.access_ended,x.open_sessions,v.status AS delivery,v.delivered_at,
          x.entry_ended AND EXISTS (SELECT 1 FROM application_grants g WHERE g.application_id=x.application_id AND g.person_id=d.person_id
            AND g.status='active' AND (g.expires_at IS NULL OR g.expires_at>clock_timestamp())) AS entry_again
        FROM organization_departure_apps x JOIN organization_departures d ON d.id=x.departure_id JOIN applications a ON a.id=x.application_id
        LEFT JOIN authority_event_deliveries v ON v.event_id=x.notice_event_id AND v.application_id=x.application_id
        WHERE x.departure_id=ANY($1::uuid[]) ORDER BY lower(a.name),a.id`, [rows.map(row => row.id)])).rows;
      const now = Date.now();
      return { contract: organizationDeparturesContract, organizationId: orgId.toLowerCase(), departures: rows.map(row => ({
        id: row.id, personId: row.person_id, reason: row.reason, endedAt: row.ended_at.toISOString(), memberAgain: row.member_again,
        apps: apps.filter(app => app.departure_id === row.id).map(app => ({ applicationId: app.application_id, name: app.name, entryEnded: app.entry_ended,
          accessEnded: app.access_ended, ...departureProof(app, row.ended_at, now, this.notices) })) })) };
    });
  }
}
