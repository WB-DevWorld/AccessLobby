import type { PoolClient } from 'pg';
import type { AuthenticatedSubject } from './auth.js';
import { ApplicationError } from './applications.js';
import { lockApplicationManager } from './application-managers.js';
import { OrganizationAssignmentStore } from './organization-assignments.js';
import { validId } from './organizations.js';

/** RPT-001. One report of who has access across an organization: for every
 * confirmed app, each current member who holds a capability now, why (given
 * directly, through a group, a job rule or a team, or lent by a colleague) and
 * until when, with their role, job and guest or supplier status. Owners and
 * administrators only. It reads; it never changes anything. */
export const accessReportContract = 'accesslobby.organization-access-report.v0.1' as const;
export const accessReportRowLimit = 5000;
const fail = (status: number, code: string): never => { throw new ApplicationError(status, code); };

type Row = { installation_id: string; application_name: string; person_id: string; role: string; job: string | null;
  external_kind: string | null; supplier_name: string | null; external_ends_at: Date | null; capability: string; source_kind: string;
  follows: string | null; expires_at: Date };

export class AccessReportStore extends OrganizationAssignmentStore {
  async report(actor: string, organizationId: string, auth?: AuthenticatedSubject) {
    if (!validId(organizationId)) return fail(404, 'organization_not_found');
    return this.transaction(actor, auth, async db => {
      if (!await lockApplicationManager(db, { owner_person_id: '', owner_organization_id: organizationId }, actor)) return fail(404, 'organization_not_found');
      return this.build(db, organizationId.toLowerCase());
    });
  }

  private async build(db: PoolClient, organizationId: string) {
    const name = (await db.query<{ name: string }>('SELECT name FROM organizations WHERE id=$1', [organizationId])).rows[0]?.name ?? '';
    const apps = (await db.query<{ id: string; name: string; people: number }>(`SELECT i.id,a.name,
        (SELECT count(DISTINCT x.term_id)::int FROM organization_assignments x WHERE x.installation_id=i.id AND x.ended_at IS NULL
          AND x.starts_at<=clock_timestamp() AND x.expires_at>clock_timestamp()) AS people
      FROM organization_installations i JOIN applications a ON a.id=i.application_id
      WHERE i.organization_id=$1 AND i.state='confirmed' ORDER BY lower(a.name),i.id`, [organizationId])).rows;
    // Every reason that holds now, for people whose membership is current. A guest or supplier past their date holds nothing.
    const rows = (await db.query<Row>(`WITH reasons AS (
        SELECT a.installation_id,a.term_id,a.capability,a.source_kind,a.expires_at,g.label AS follows
          FROM organization_assignments a
          LEFT JOIN assignment_group_members gm ON gm.id=a.group_member_id
          LEFT JOIN assignment_groups g ON g.id=gm.group_id
          WHERE a.organization_id=$1 AND a.ended_at IS NULL AND a.starts_at<=clock_timestamp() AND a.expires_at>clock_timestamp()
        UNION ALL
        SELECT d.installation_id,d.delegate_term_id,d.capability,'delegated',d.ends_at,NULL
          FROM organization_delegations d
          WHERE d.organization_id=$1 AND d.ended_at IS NULL AND d.starts_at<=clock_timestamp() AND d.ends_at>clock_timestamp())
      SELECT r.installation_id,ap.name AS application_name,p.person_id,m.role,j.job,x.kind AS external_kind,x.supplier_name,
          x.ends_at AS external_ends_at,r.capability,r.source_kind,r.follows,r.expires_at
        FROM reasons r
        JOIN organization_installations i ON i.id=r.installation_id AND i.state='confirmed'
        JOIN applications ap ON ap.id=i.application_id
        JOIN organization_membership_periods p ON p.id=r.term_id AND p.ended_at IS NULL
        JOIN organization_memberships m ON m.organization_id=p.organization_id AND m.person_id=p.person_id AND m.status='active'
        LEFT JOIN organization_member_jobs j ON j.term_id=r.term_id AND j.ended_at IS NULL
        LEFT JOIN organization_external_participants x ON x.term_id=r.term_id AND x.ended_at IS NULL
        WHERE x.id IS NULL OR x.ends_at>clock_timestamp()
        ORDER BY lower(ap.name),r.installation_id,p.person_id,r.capability,r.source_kind,r.expires_at
        LIMIT $2`, [organizationId, accessReportRowLimit + 1])).rows;
    const truncated = rows.length > accessReportRowLimit;
    return {
      contract: accessReportContract, organizationId, organizationName: name, generatedAt: new Date().toISOString(), truncated,
      apps: apps.map(app => ({ installationId: app.id, applicationName: app.name, people: app.people })),
      rows: rows.slice(0, accessReportRowLimit).map(row => ({
        installationId: row.installation_id, applicationName: row.application_name, personId: row.person_id, role: row.role,
        job: row.job, participant: row.external_kind ? { kind: row.external_kind, supplierName: row.supplier_name,
          endsAt: row.external_ends_at!.toISOString() } : null,
        capability: row.capability, sourceKind: row.source_kind, ...(row.follows ? { groupName: row.follows } : {}),
        expiresAt: row.expires_at.toISOString() })),
    };
  }
}

const csvCell = (value: unknown) => {
  const text = value === null || value === undefined ? '' : String(value);
  // A cell that a spreadsheet could read as a formula starts with a quote mark.
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

export function accessReportCsv(report: Awaited<ReturnType<AccessReportStore['report']>>): string {
  const head = ['application', 'person_id', 'role', 'job', 'guest_or_supplier', 'supplier_name', 'guest_or_supplier_until',
    'capability', 'why', 'group', 'until'];
  const lines = report.rows.map(row => [row.applicationName, row.personId, row.role, row.job, row.participant?.kind,
    row.participant?.supplierName, row.participant?.endsAt, row.capability, row.sourceKind, row.groupName, row.expiresAt].map(csvCell).join(','));
  return [head.join(','), ...lines].join('\r\n') + '\r\n';
}
