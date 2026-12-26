import type { AuthenticatedSubject } from './auth.js';
import { OrganizationError, OrganizationStore, validId, type OrganizationRole } from './organizations.js';
import { readOrganizationContacts } from './organization-contacts.js';
import type { MemberListVisibility } from './organization-member-names.js';
import { organizationProfile, organizationProfileColumns, type OrganizationProfileRow } from './organization-profile.js';

export const organizationOverviewContract = 'accesslobby.organization-overview.v0.1' as const;
export const organizationMembersContract = 'accesslobby.organization-members.v0.1' as const;
export const organizationInvitationsContract = 'accesslobby.organization-invitations.v0.1' as const;
const pageSize = 25;
const fail = (status: number, code: string): never => { throw new OrganizationError(status, code); };
const layout = 'xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx';
type InvitationRole = 'administrator' | 'member';
export type InvitationState = 'pending' | 'expired' | 'accepted' | 'declined' | 'revoked';
export type MemberQuery = { after?: string; role?: OrganizationRole; personIdPrefix?: string; name?: string };
export type InvitationQuery = { after?: string; role?: InvitationRole; personIdPrefix?: string;
  status?: InvitationState; invitationId?: string };

function queryRecord(value: unknown): Record<string, unknown> {
  if (value === undefined) return {};
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(value))) return fail(400, 'invalid_organization_query');
  return value as Record<string, unknown>;
}
function prefix(value: unknown): string {
  if (typeof value !== 'string') return fail(400, 'invalid_organization_query');
  const lower = value.toLowerCase();
  if (!/^[0-9a-f-]{4,36}$/.test(lower) || ![...lower].every((c, i) => layout[i] === '-' ? c === '-' : c !== '-')) {
    return fail(400, 'invalid_organization_query');
  }
  return lower;
}

export function parseOrganizationMemberQuery(value: unknown): MemberQuery {
  const query: MemberQuery = {};
  for (const [key, source] of Object.entries(queryRecord(value))) {
    if (!['after', 'role', 'personIdPrefix', 'name'].includes(key) || typeof source !== 'string') return fail(400, 'invalid_organization_query');
    if (key === 'after') { if (!validId(source)) return fail(400, 'invalid_organization_query'); query.after = source.toLowerCase(); }
    else if (source) {
      if (key === 'personIdPrefix') query.personIdPrefix = prefix(source);
      else if (key === 'name') {
        const name = source.trim();
        if ([...name].length > 80 || /[\u0000-\u001f\u007f]/.test(name)) return fail(400, 'invalid_organization_query');
        if (name) query.name = name;
      } else if (['owner', 'administrator', 'member'].includes(source)) query.role = source as OrganizationRole;
      else return fail(400, 'invalid_organization_query');
    }
  }
  return query;
}

export function parseOrganizationInvitationQuery(value: unknown): InvitationQuery {
  const query: InvitationQuery = {};
  for (const [key, source] of Object.entries(queryRecord(value))) {
    if (!['after', 'role', 'personIdPrefix', 'status', 'invitationId'].includes(key) || typeof source !== 'string') {
      return fail(400, 'invalid_organization_query');
    }
    if (key === 'after' || key === 'invitationId') {
      if (!validId(source)) return fail(400, 'invalid_organization_query'); query[key] = source.toLowerCase();
    } else if (source) {
      if (key === 'personIdPrefix') query.personIdPrefix = prefix(source);
      else if (key === 'role' && ['administrator', 'member'].includes(source)) query.role = source as InvitationRole;
      else if (key === 'status' && ['pending', 'expired', 'accepted', 'declined', 'revoked'].includes(source)) query.status = source as InvitationState;
      else return fail(400, 'invalid_organization_query');
    }
  }
  return query;
}

type InvitationRow = { id: string; person_id: string; role: InvitationRole;
  status: 'pending' | 'accepted' | 'declined' | 'revoked'; expires_at: Date; created_at: Date;
  decided_at: Date | null; person_active: boolean; already_member: boolean; current_invitation: boolean };

/** These are organization-member views, never platform-operator directories. */
export class OrganizationWorkspaceStore {
  constructor(private readonly organizations: OrganizationStore, private readonly staffImport = false) {}

  async overview(personId: string, organizationId: string, auth?: AuthenticatedSubject) {
    return this.organizations.readWorkspace(personId, organizationId, false, auth, async (db, viewerRole) => {
      const row = (await db.query<{ id: string; name: string; staff_import: boolean;
        member_list_visibility: MemberListVisibility; own_name: string | null } & OrganizationProfileRow>(
        `SELECT id,name,member_list_visibility,(SELECT n.name FROM organization_member_names n WHERE n.organization_id=organizations.id AND n.person_id=$2) AS own_name,${organizationProfileColumns},EXISTS(SELECT 1 FROM staff_import_settings s WHERE s.organization_id=organizations.id AND s.status='on') AS staff_import
          FROM organizations WHERE id=$1`, [organizationId, personId])).rows[0];
      if (!row) return fail(404, 'organization_not_found');
      // Additive first-party fields; the web parser ignores keys it does not know.
      return { contract: organizationOverviewContract, person: { id: personId },
        organization: { id: row.id, name: row.name, ...organizationProfile(row) }, viewerRole,
        // NAM-001: the name this person shows here, and who sees the member list.
        ownName: row.own_name, memberListVisibleTo: row.member_list_visibility,
        // SCIM-001: only an owner of an organization that has it on learns that the page exists.
        ...(this.staffImport && viewerRole === 'owner' && row.staff_import ? { staffImport: true as const } : {}),
        // ORG-002: owners and administrators only.
        ...(viewerRole === 'member' ? {} : { contacts: await readOrganizationContacts(db, organizationId) }) };
    });
  }

  async members(personId: string, organizationId: string, source?: unknown, auth?: AuthenticatedSubject) {
    return this.organizations.readWorkspace(personId, organizationId, false, auth, async (db, viewerRole) => {
      const query = parseOrganizationMemberQuery(source);
      const result = await db.query<{ person_id: string; role: OrganizationRole; name: string | null }>(`SELECT m.person_id,m.role,n.name
        FROM organization_memberships m JOIN organizations o ON o.id=m.organization_id
          LEFT JOIN organization_member_names n ON n.organization_id=m.organization_id AND n.person_id=m.person_id
        WHERE m.organization_id=$1 AND m.status='active'
          AND ($2::uuid IS NULL OR m.person_id>$2::uuid) AND ($3::text IS NULL OR m.role=$3)
          AND ($4::text IS NULL OR m.person_id::text LIKE $4 || '%' ESCAPE '\\')
          AND ($6::text IS NULL OR strpos(lower(n.name),lower($6))>0)
          AND ($7::boolean OR o.member_list_visibility='everyone' OR m.role<>'member' OR m.person_id=$8)
        ORDER BY m.person_id LIMIT $5`, [organizationId, query.after ?? null, query.role ?? null,
        query.personIdPrefix ?? null, pageSize + 1, query.name ?? null, viewerRole !== 'member', personId]);
      const rows = result.rows.slice(0, pageSize);
      return { contract: organizationMembersContract, person: { id: personId }, organizationId: organizationId.toLowerCase(),
        viewerRole, members: rows.map(row => ({ personId: row.person_id, role: row.role, name: row.name })),
        nextCursor: result.rows.length > pageSize ? rows.at(-1)!.person_id : null };
    });
  }

  async invitations(personId: string, organizationId: string, source?: unknown, auth?: AuthenticatedSubject) {
    return this.organizations.readWorkspace(personId, organizationId, true, auth, async (db, viewerRole) => {
      const query = parseOrganizationInvitationQuery(source), asOf = new Date();
      const result = await db.query<InvitationRow>(`SELECT i.id,i.invited_person_id AS person_id,i.role,i.status,
        i.expires_at,i.created_at,i.decided_at,p.status='active' AS person_active,
        EXISTS(SELECT 1 FROM organization_memberships m WHERE m.organization_id=i.organization_id
          AND m.person_id=i.invited_person_id AND m.status='active') AS already_member,
        EXISTS(SELECT 1 FROM organization_invitations n WHERE n.organization_id=i.organization_id
          AND n.invited_person_id=i.invited_person_id AND n.status='pending' AND n.expires_at>$6::timestamptz) AS current_invitation
        FROM organization_invitations i JOIN persons p ON p.id=i.invited_person_id
        WHERE i.organization_id=$1 AND ($2::uuid IS NULL OR i.id>$2::uuid)
          AND ($3::text IS NULL OR i.role=$3) AND ($4::text IS NULL OR i.invited_person_id::text LIKE $4 || '%' ESCAPE '\\')
          AND ($5::text IS NULL OR CASE WHEN i.status='pending' AND i.expires_at<=$6::timestamptz THEN 'expired' ELSE i.status END=$5)
          AND ($7::uuid IS NULL OR i.id=$7::uuid) ORDER BY i.id LIMIT $8`,
      [organizationId, query.after ?? null, query.role ?? null, query.personIdPrefix ?? null,
        query.status ?? null, asOf, query.invitationId ?? null, pageSize + 1]);
      const rows = result.rows.slice(0, pageSize);
      return { contract: organizationInvitationsContract, person: { id: personId }, organizationId: organizationId.toLowerCase(),
        viewerRole: viewerRole as Exclude<OrganizationRole, 'member'>, asOf: asOf.toISOString(),
        invitations: rows.map(row => {
          const pendingExpired = row.status === 'pending' && row.expires_at.getTime() <= asOf.getTime();
          const canManageRole = viewerRole === 'owner' || row.role === 'member';
          return { id: row.id, personId: row.person_id, role: row.role, status: row.status, pendingExpired,
            expiresAt: row.expires_at.toISOString(), createdAt: row.created_at.toISOString(), decidedAt: row.decided_at?.toISOString() ?? null,
            canRevoke: canManageRole && row.status === 'pending' && !pendingExpired,
            canReplace: canManageRole && row.person_active && !row.already_member && !row.current_invitation &&
              (pendingExpired || row.status === 'declined' || row.status === 'revoked') };
        }), nextCursor: result.rows.length > pageSize ? rows.at(-1)!.id : null };
    });
  }
}
