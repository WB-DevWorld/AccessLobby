import type { PoolClient } from 'pg';
import type { AuthenticatedSubject } from './auth.js';
import { parseInviterName } from './inviter-name.js';
import { OrganizationError, validId, type OrganizationStore } from './organizations.js';

/** NAM-001: names people chose to show to an organization, and who sees its member list. */
export const organizationMemberNamesContract = 'accesslobby.organization-member-names.v0.1' as const;
export const memberListVisibilities = ['everyone', 'managers'] as const;
export type MemberListVisibility = typeof memberListVisibilities[number];
const maximumIds = 100, maximumNames = 500;
const fail = (status: number, code: string): never => { throw new OrganizationError(status, code); };
const plain = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const visibility = (value: unknown): value is MemberListVisibility => (memberListVisibilities as readonly unknown[]).includes(value);

/** The same plain-text rule as an inviter's name: no link, address or phone number. */
export function parseMemberName(value: unknown): string | null {
  try { return parseInviterName(value); } catch { return fail(400, 'invalid_member_name'); }
}

/** Callers hold the organization lock and have checked that the membership is active. */
export async function saveMemberName(db: PoolClient, organizationId: string, personId: string, name: string): Promise<void> {
  await db.query(`INSERT INTO organization_member_names(organization_id,person_id,name) VALUES($1,$2,$3)
    ON CONFLICT(organization_id,person_id) DO UPDATE SET name=EXCLUDED.name,updated_at=clock_timestamp()
      WHERE organization_member_names.name<>EXCLUDED.name`, [organizationId, personId, name]);
}

export class OrganizationMemberNamesStore {
  constructor(private readonly organizations: OrganizationStore) {}

  /** `?ids=` is a comma-separated list of the person IDs a page already shows. Without it, the answer
   * lists the names this person may see, in alphabetical order, to choose from in a form.
   * People without a name, and anyone who is not an active member, are left out. */
  async names(personId: string, organizationId: string, source: unknown, auth?: AuthenticatedSubject) {
    const query = plain(source) ? source : {}, listed = typeof query.ids === 'string' ? query.ids.toLowerCase().split(',') : null;
    if (Object.keys(query).some(key => key !== 'ids') || query.ids !== undefined && !listed ||
        listed && (listed.length > maximumIds || !listed.every(validId))) return fail(400, 'invalid_member_name_query');
    return this.organizations.readWorkspace(personId, organizationId, false, auth, async (db, viewerRole) => {
      const rows = (await db.query<{ person_id: string; name: string }>(`SELECT n.person_id,n.name FROM organization_member_names n
        JOIN organization_memberships m ON m.organization_id=n.organization_id AND m.person_id=n.person_id AND m.status='active'
        JOIN organizations o ON o.id=n.organization_id
        WHERE n.organization_id=$1 AND ($2::uuid[] IS NULL OR n.person_id=ANY($2::uuid[]))
          AND ($2::uuid[] IS NOT NULL OR $3::boolean OR o.member_list_visibility='everyone' OR m.role<>'member' OR n.person_id=$4)
        ORDER BY lower(n.name),n.person_id LIMIT $5`, [organizationId, listed, viewerRole !== 'member', personId, maximumNames])).rows;
      return { contract: organizationMemberNamesContract, organizationId: organizationId.toLowerCase(),
        names: rows.map(row => ({ personId: row.person_id, name: row.name })) };
    });
  }

  /** Body `{ "name": "…" | null }`. Only the person's own name in this organization; null removes it. */
  async setOwn(personId: string, organizationId: string, input: unknown, auth?: AuthenticatedSubject) {
    if (!plain(input) || Object.keys(input).length !== 1 || input.name === undefined) return fail(400, 'invalid_member_name');
    const name = parseMemberName(input.name);
    return this.organizations.readWorkspace(personId, organizationId, false, auth, async db => {
      if (name) await saveMemberName(db, organizationId, personId, name);
      else await db.query('DELETE FROM organization_member_names WHERE organization_id=$1 AND person_id=$2', [organizationId, personId]);
      return { contract: organizationMemberNamesContract, organizationId: organizationId.toLowerCase(), personId, name };
    });
  }

  /** Body `{ "visibleTo": "everyone" | "managers" }`. Owners only. */
  async setVisibility(personId: string, organizationId: string, input: unknown, auth?: AuthenticatedSubject) {
    if (!plain(input) || Object.keys(input).length !== 1 || !visibility(input.visibleTo)) return fail(400, 'invalid_member_list_visibility');
    const visibleTo = input.visibleTo;
    return this.organizations.manageWorkspace(personId, organizationId, auth, async (db, role, event) => {
      if (role !== 'owner') return fail(403, 'membership_permission_denied');
      const changed = (await db.query('UPDATE organizations SET member_list_visibility=$2 WHERE id=$1 AND member_list_visibility<>$2',
        [organizationId, visibleTo])).rowCount === 1;
      if (changed) await event('organization.member_list_changed');
      return { contract: organizationMemberNamesContract, organizationId: organizationId.toLowerCase(), visibleTo, changed };
    });
  }
}
