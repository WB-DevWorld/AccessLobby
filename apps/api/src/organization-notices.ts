import type { AuthenticatedSubject } from './auth.js';
import { limitToOrganization } from './company-scope.js';
import { ApplicationError } from './applications.js';
import { lockApplicationManager } from './application-managers.js';
import { OrganizationAssignmentStore } from './organization-assignments.js';
import { countManagers, managersMissing, managersPolicy } from './organization-managers.js';
import { secondOwnerDue } from './organization-owners.js';
import { validId } from './organizations.js';

/** NOTE-001. What needs a person's attention in one organization, worked out
 * when they look, from records that already exist; nothing is stored and no
 * email is sent. Every member sees access lent to them in the last week and
 * their own guest or supplier end date. Owners and administrators also see
 * access requests waiting for a decision, guests and suppliers they sponsor
 * whose time ends within two weeks, and guests and suppliers whose sponsor is
 * no longer an owner or administrator here. OWN-004 adds what the company still
 * needs: more people who can manage it, and who leaves soon. OWN-006 adds the
 * second owner and by when. */
export const organizationNoticesContract = 'accesslobby.organization-notices.v0.1' as const;
const soonDays = 14;
const recentDays = 7;
const limit = 50;
const fail = (status: number, code: string): never => { throw new ApplicationError(status, code); };
const iso = (value: Date) => value.toISOString();

export class OrganizationNoticeStore extends OrganizationAssignmentStore {
  async notices(actor: string, organizationId: string, auth?: AuthenticatedSubject) {
    if (!validId(organizationId)) return fail(404, 'organization_not_found');
    const org = organizationId.toLowerCase();
    return this.transaction(actor, auth, async db => {
      const term = (await db.query<{ id: string }>(`SELECT id FROM organization_membership_periods
        WHERE organization_id=$1 AND person_id=$2 AND ended_at IS NULL`, [org, actor])).rows[0];
      if (!term) return fail(404, 'organization_not_found');
      const manager = await lockApplicationManager(db, { owner_person_id: '', owner_organization_id: org }, actor);
      await limitToOrganization(db, org);

      const lent = (await db.query<{ id: string; installation_id: string; application_name: string; capability: string; lender_person_id: string;
        starts_at: Date; ends_at: Date }>(`SELECT d.id,d.installation_id,a.name AS application_name,d.capability,g.person_id AS lender_person_id,d.starts_at,d.ends_at
        FROM organization_delegations d JOIN organization_membership_periods g ON g.id=d.delegator_term_id
        JOIN organization_installations i ON i.id=d.installation_id JOIN applications a ON a.id=i.application_id
        WHERE d.delegate_term_id=$1 AND d.ended_at IS NULL AND d.ends_at>clock_timestamp() AND d.created_at>clock_timestamp()-make_interval(days => $2)
        ORDER BY d.starts_at,d.id LIMIT ${limit}`, [term.id, recentDays])).rows;
      const mine = (await db.query<{ kind: string; supplier_name: string | null; ends_at: Date }>(`SELECT kind,supplier_name,ends_at
        FROM organization_external_participants WHERE term_id=$1 AND ended_at IS NULL`, [term.id])).rows[0];

      let requests: { installation_id: string; application_name: string; waiting: number; oldest_at: Date }[] = [];
      let ending: { person_id: string; kind: string; supplier_name: string | null; ends_at: Date }[] = [];
      let unsponsored: { person_id: string; kind: string; supplier_name: string | null; ends_at: Date }[] = [];
      if (manager) {
        requests = (await db.query<typeof requests[number]>(`SELECT r.installation_id,a.name AS application_name,count(*)::int AS waiting,min(r.requested_at) AS oldest_at
          FROM organization_access_requests r JOIN organization_installations i ON i.id=r.installation_id AND i.state='confirmed'
          JOIN applications a ON a.id=i.application_id
          WHERE i.organization_id=$1 AND r.state='requested' AND r.expires_at>clock_timestamp() AND r.term_id<>$2
          GROUP BY r.installation_id,a.name ORDER BY min(r.requested_at),r.installation_id LIMIT ${limit}`, [org, term.id])).rows;
        ending = (await db.query<typeof ending[number]>(`SELECT p.person_id,x.kind,x.supplier_name,x.ends_at FROM organization_external_participants x
          JOIN organization_membership_periods p ON p.id=x.term_id AND p.ended_at IS NULL
          WHERE x.organization_id=$1 AND x.ended_at IS NULL AND x.sponsor_person_id=$2 AND x.ends_at<=clock_timestamp()+make_interval(days => $3)
          ORDER BY x.ends_at,p.person_id LIMIT ${limit}`, [org, actor, soonDays])).rows;
        // A sponsor who left or is no longer an owner or administrator cannot extend or end the stay any more.
        unsponsored = (await db.query<typeof unsponsored[number]>(`SELECT p.person_id,x.kind,x.supplier_name,x.ends_at FROM organization_external_participants x
          JOIN organization_membership_periods p ON p.id=x.term_id AND p.ended_at IS NULL
          WHERE x.organization_id=$1 AND x.ended_at IS NULL AND NOT EXISTS (SELECT 1 FROM organization_memberships m
            WHERE m.organization_id=x.organization_id AND m.person_id=x.sponsor_person_id AND m.status='active' AND m.role IN ('owner','administrator'))
          ORDER BY x.ends_at,p.person_id LIMIT ${limit}`, [org])).rows;
      }
      const count = manager ? await countManagers(db, org) : null, missing = count ? managersMissing(count) : 0;
      const dueAt = missing ? (await db.query<{ due: Date | null }>('SELECT managers_due_at AS due FROM organizations WHERE id=$1', [org])).rows[0]?.due ?? null : null;
      const secondOwner = manager ? await secondOwnerDue(db, org) : null;
      const leaving = manager ? (await db.query<{ person_id: string; leaves_from: Date }>(`SELECT person_id,leaving_announced_at+make_interval(days=>$2) AS leaves_from
        FROM organization_memberships WHERE organization_id=$1 AND status='active' AND role='administrator' AND leaving_announced_at>=joined_at
        ORDER BY leaving_announced_at,person_id LIMIT ${limit}`, [org, managersPolicy.leavingDays])).rows : [];
      const stay = (row: { person_id: string; kind: string; supplier_name: string | null; ends_at: Date }) =>
        ({ personId: row.person_id, kind: row.kind, ...(row.supplier_name ? { supplierName: row.supplier_name } : {}), endsAt: iso(row.ends_at) });
      return { contract: organizationNoticesContract, organizationId: org, manager,
        lentToMe: lent.map(row => ({ id: row.id, installationId: row.installation_id, applicationName: row.application_name, capability: row.capability,
          lenderPersonId: row.lender_person_id, startsAt: iso(row.starts_at), endsAt: iso(row.ends_at) })),
        myParticipation: mine ? { kind: mine.kind, ...(mine.supplier_name ? { supplierName: mine.supplier_name } : {}), endsAt: iso(mine.ends_at) } : null,
        waitingRequests: requests.map(row => ({ installationId: row.installation_id, applicationName: row.application_name, waiting: row.waiting,
          oldestAt: iso(row.oldest_at) })),
        sponsoredEndingSoon: ending.map(stay),
        withoutSponsor: unsponsored.map(stay),
        managers: count ? { missing, dueAt: dueAt ? iso(dueAt) : null, appsPaused: !!dueAt && dueAt.getTime() <= Date.now(), oneOwner: count.owners === 1 } : null,
        secondOwner: secondOwner && { owners: secondOwner.owners, dueAt: iso(secondOwner.dueAt) },
        leavingSoon: leaving.map(row => ({ personId: row.person_id, leavesFrom: iso(row.leaves_from) })) };
    });
  }
}
