import type { AuthenticatedSubject } from './auth.js';
import { limitToOrganization } from './company-scope.js';
import { ApplicationError } from './applications.js';
import { OrganizationAssignmentStore, effectiveReasons, isCapability } from './organization-assignments.js';
import { validId } from './organizations.js';

/** One read for an organization's "Apps" page (api-style: one call per page).
 * Owners and administrators see offers waiting and confirmed installations
 * with their workspace reference; members see confirmed installations only.
 * Everyone sees their own access as it holds right now, and their own access
 * requests from the last 30 days. Nothing about other members is returned. */
export const companyAppsContract = 'accesslobby.company-apps.v0.1' as const;
const fail = (status: number, code: string): never => { throw new ApplicationError(status, code); };

export class CompanyAppsPage extends OrganizationAssignmentStore {
  async page(actor: string, organizationId: string, auth?: AuthenticatedSubject) {
    if (!validId(organizationId)) return fail(404, 'organization_not_found');
    const org = organizationId.toLowerCase();
    return this.transaction(actor, auth, async db => {
      const member = (await db.query<{ role: string; name: string; term_id: string | null }>(`SELECT m.role,o.name,p.id AS term_id
        FROM organization_memberships m JOIN organizations o ON o.id=m.organization_id AND o.status='active'
        LEFT JOIN organization_membership_periods p ON p.organization_id=m.organization_id AND p.person_id=m.person_id AND p.ended_at IS NULL
        WHERE m.organization_id=$1 AND m.person_id=$2 AND m.status='active' FOR SHARE OF m`, [org, actor])).rows[0];
      if (!member) return fail(404, 'organization_not_found');
      await limitToOrganization(db, org);
      const manager = member.role === 'owner' || member.role === 'administrator';
      const installations = (await db.query<{ id: string; application_name: string; client_id: string; publisher_name: string; state: string;
        revision: string; expires_at: Date; workspace_binding_ref: string | null; offered_at: Date }>(
        `SELECT i.id,a.name AS application_name,a.client_id,p.name AS publisher_name,i.state,i.revision::text AS revision,i.expires_at,
          i.workspace_binding_ref,i.offered_at FROM organization_installations i JOIN applications a ON a.id=i.application_id
          -- OWN-005: after a move, the app's current organization publishes it.
          JOIN organizations p ON p.id=COALESCE(a.owner_organization_id,i.publisher_organization_id)
          WHERE i.organization_id=$1 AND (i.state='confirmed' OR ($2::boolean AND i.state='offered' AND i.expires_at>clock_timestamp()))
          ORDER BY i.state='offered' DESC,lower(a.name),i.id LIMIT 100`, [org, manager])).rows;
      const access: { installationId: string; capability: string; sourceKind: string; expiresAt: string }[] = [];
      if (member.term_id) {
        const pairs = (await db.query<{ installation_id: string; capability: string }>(`SELECT DISTINCT installation_id,capability FROM (
            SELECT installation_id,capability FROM organization_assignments WHERE term_id=$1 AND ended_at IS NULL AND expires_at>clock_timestamp()
            UNION SELECT installation_id,capability FROM organization_delegations WHERE delegate_term_id=$1 AND ended_at IS NULL AND ends_at>clock_timestamp()
          ) c ORDER BY installation_id,capability LIMIT 200`, [member.term_id])).rows;
        for (const pair of pairs) {
          if (!isCapability(pair.capability)) continue;
          const reasons = await effectiveReasons(db, pair.installation_id, member.term_id, pair.capability);
          // The longest-lasting reason says how long access holds; each source is listed once.
          for (const kind of ['direct', 'group', 'delegated'] as const) {
            const ofKind = reasons.filter(reason => reason.sourceKind === kind);
            if (!ofKind.length) continue;
            access.push({ installationId: pair.installation_id, capability: pair.capability, sourceKind: kind,
              expiresAt: new Date(Math.max(...ofKind.map(reason => reason.expiresAt.getTime()))).toISOString() });
          }
        }
      }
      const requests = member.term_id ? (await db.query<{ id: string; installation_id: string; capability: string; reason: string; requested_days: number;
        state: string; requested_at: Date; expires_at: Date; decided_at: Date | null; decision_note: string | null }>(
        `SELECT id,installation_id,capability,reason,requested_days,state,requested_at,expires_at,decided_at,decision_note
          FROM organization_access_requests WHERE term_id=$1 AND requested_at>clock_timestamp()-interval '30 days'
          ORDER BY requested_at DESC,id LIMIT 50`, [member.term_id])).rows : [];
      // Lending (DLG-001): what the caller lent or was lent, still current.
      const lent = member.term_id ? (await db.query<{ id: string; installation_id: string; capability: string; starts_at: Date; ends_at: Date;
        given: boolean; other_person_id: string }>(`SELECT d.id,d.installation_id,d.capability,d.starts_at,d.ends_at,(d.delegator_term_id=$1) AS given,
          CASE WHEN d.delegator_term_id=$1 THEN r.person_id ELSE g.person_id END AS other_person_id
          FROM organization_delegations d JOIN organization_membership_periods g ON g.id=d.delegator_term_id
          JOIN organization_membership_periods r ON r.id=d.delegate_term_id
          WHERE (d.delegator_term_id=$1 OR d.delegate_term_id=$1) AND d.ended_at IS NULL AND d.ends_at>clock_timestamp()
          ORDER BY d.starts_at,d.id LIMIT 50`, [member.term_id])).rows : [];
      return { contract: companyAppsContract, organizationId: org, organizationName: member.name, viewerRole: member.role, canManage: manager,
        installations: installations.map(row => ({ id: row.id, applicationName: row.application_name, clientId: row.client_id,
          publisherName: row.publisher_name, state: row.state, ...(manager ? { revision: row.revision, workspaceBindingRef: row.workspace_binding_ref } : {}),
          ...(row.state === 'offered' ? { offeredAt: row.offered_at.toISOString(), expiresAt: row.expires_at.toISOString() } : {}) })),
        myAccess: access,
        myRequests: requests.map(row => ({ id: row.id, installationId: row.installation_id, capability: row.capability, reason: row.reason,
          days: row.requested_days, state: row.state === 'requested' && row.expires_at.getTime() <= Date.now() ? 'expired' : row.state,
          requestedAt: row.requested_at.toISOString(), ...(row.decided_at ? { decidedAt: row.decided_at.toISOString() } : {}),
          ...(row.decision_note ? { note: row.decision_note } : {}) })),
        myDelegations: lent.map(row => ({ id: row.id, installationId: row.installation_id, capability: row.capability, direction: row.given ? 'given' : 'received',
          otherPersonId: row.other_person_id, startsAt: row.starts_at.toISOString(), endsAt: row.ends_at.toISOString() })) };
    });
  }
}
