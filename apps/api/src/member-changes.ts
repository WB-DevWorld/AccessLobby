import type { AuthenticatedSubject } from './auth.js';
import { leavingAllowedAt, mustNameReplacement, protectedEarlierOwners } from './organization-managers.js';
import { OrganizationError, validId, type OrganizationRole, type OrganizationStore } from './organizations.js';

/**
 * MBR-001: remove people, or change their role, one or many at a time, after
 * seeing what each change does. The preview writes nothing. Applying checks
 * the whole list first, then uses the same single-person writers as before.
 */
export const memberChangesContract = 'accesslobby.organization-member-changes.v0.1' as const;
export const memberChangeLimit = 25;
const listedApps = 10;
export type MemberChange = 'remove' | OrganizationRole;
export type MemberChangeBlock = 'not_a_member' | 'permission' | 'last_owner' | 'no_change' | 'person_unavailable' | 'yourself' |
  'managers_required' | 'earlier_owner';
const fail = (status: number, code: string): never => { throw new OrganizationError(status, code); };
const isRole = (value: unknown): value is OrganizationRole => value === 'owner' || value === 'administrator' || value === 'member';
const isChange = (value: unknown): value is MemberChange => value === 'remove' || isRole(value);

function people(values: unknown[]): string[] {
  if (!values.length || values.length > memberChangeLimit || !values.every(validId)) return fail(400, 'invalid_member_change');
  const ids = values.map(value => value.toLowerCase());
  return new Set(ids).size === ids.length ? ids : fail(400, 'invalid_member_change');
}

/** `?change=remove&person=<id>&person=<id>` */
export function parseMemberChangeQuery(value: unknown): { change: MemberChange; people: string[] } {
  const query = (value ?? {}) as Record<string, unknown>;
  if (Object.keys(query).some(key => key !== 'change' && key !== 'person') || !isChange(query.change)) return fail(400, 'invalid_member_change');
  return { change: query.change, people: people(Array.isArray(query.person) ? query.person : [query.person]) };
}

/** Body `{ "change": "remove", "people": [{ "personId", "expectedRole" }] }`; `expectedRole` is what the preview showed. */
export function parseMemberChangeBody(value: unknown): { change: MemberChange; people: string[]; roles: OrganizationRole[] } {
  const body = value as Record<string, unknown> | null;
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length !== 2 || !isChange(body.change) || !Array.isArray(body.people)) {
    return fail(400, 'invalid_member_change');
  }
  const items = body.people as unknown[], roles: OrganizationRole[] = [];
  for (const item of items) {
    const entry = item as Record<string, unknown> | null;
    if (!entry || typeof entry !== 'object' || Object.keys(entry).length !== 2 || !isRole(entry.expectedRole)) return fail(400, 'invalid_member_change');
    roles.push(entry.expectedRole);
  }
  return { change: body.change, people: people(items.map(item => (item as { personId: unknown }).personId)), roles };
}

export class MemberChangesStore {
  constructor(private readonly organizations: OrganizationStore) {}

  async preview(actor: string, orgId: string, change: MemberChange, ids: string[], auth?: AuthenticatedSubject) {
    const self = actor.toLowerCase();
    return this.organizations.readWorkspace(actor, orgId, false, auth, async (db, viewerRole) => {
      // A member may look at one change only: leaving.
      if (viewerRole === 'member' && (change !== 'remove' || ids.length !== 1 || ids[0] !== self)) return fail(403, 'membership_permission_denied');
      const rows = (await db.query<{ person_id: string; role: OrganizationRole; joined_at: Date; active: boolean; administrator_invitations: number; member_invitations: number }>(
        `WITH pending AS (
            SELECT invited_by,role FROM organization_invitations WHERE organization_id=$1 AND status='pending' AND expires_at>clock_timestamp()
            UNION ALL SELECT invited_by,role FROM organization_email_invitations WHERE organization_id=$1 AND status='pending' AND expires_at>clock_timestamp())
        SELECT m.person_id,m.role,m.joined_at,p.status='active' AS active,
          (SELECT count(*)::int FROM pending i WHERE i.invited_by=m.person_id AND i.role='administrator') AS administrator_invitations,
          (SELECT count(*)::int FROM pending i WHERE i.invited_by=m.person_id AND i.role='member') AS member_invitations
        FROM organization_memberships m JOIN persons p ON p.id=m.person_id WHERE m.organization_id=$1 AND m.person_id=ANY($2::uuid[]) AND m.status='active'`,
        [orgId, ids])).rows;
      // Owners who can still act. The same rule as the writers: at least one other must remain.
      const owners = new Set((await db.query<{ person_id: string }>(`SELECT m.person_id FROM organization_memberships m JOIN persons p ON p.id=m.person_id
        WHERE m.organization_id=$1 AND m.status='active' AND m.role='owner' AND p.status='active'`, [orgId])).rows.map(row => row.person_id));
      const ownersBefore = owners.size;
      const apps = (await db.query<{ id: string; name: string; total: number }>(`SELECT id,name,count(*) OVER()::int AS total FROM applications
        WHERE owner_organization_id=$1 AND status<>'cancelled' ORDER BY name,id LIMIT $2`, [orgId, listedApps])).rows;
      // What ends with the membership: places in branches and teams (UNIT-001), and what the company lets the person do in an app (ASSIGN-001).
      const units = change !== 'remove' ? [] : (await db.query<{ person_id: string; name: string }>(`SELECT s.person_id,u.name FROM organization_unit_members s
        JOIN organization_units u ON u.id=s.unit_id WHERE s.organization_id=$1 AND s.person_id=ANY($2::uuid[]) AND s.ended_at IS NULL ORDER BY u.name,u.id`, [orgId, ids])).rows;
      const access = change !== 'remove' ? [] : (await db.query<{ person_id: string; application: string; permission: string }>(`SELECT DISTINCT t.person_id,p.name AS application,a.capability AS permission
        FROM organization_assignments a JOIN organization_membership_periods t ON t.id=a.term_id JOIN organization_installations i ON i.id=a.installation_id
        JOIN applications p ON p.id=i.application_id
        WHERE a.organization_id=$1 AND t.person_id=ANY($2::uuid[]) AND a.ended_at IS NULL AND a.expires_at>clock_timestamp() ORDER BY application,permission`, [orgId, ids])).rows;
      // LEAVE-001: entry to the organization's own apps that was given to the person one by one ends too.
      const entry = change !== 'remove' ? [] : (await db.query<{ person_id: string; name: string }>(`SELECT g.person_id,a.name FROM application_grants g
        JOIN applications a ON a.id=g.application_id WHERE a.owner_organization_id=$1 AND g.person_id=ANY($2::uuid[]) AND g.status='active'
        ORDER BY lower(a.name),a.id`, [orgId, ids])).rows;
      // OWN-004: leaving waits for a replacement. OWN-003: a returned owner is safe for a while after a rescue.
      const own = rows.find(item => item.person_id === self), leaving = change === 'remove' && ids.includes(self) && own;
      const replace = leaving ? await mustNameReplacement(db, orgId, self, own.role, false) : false;
      const leavesFrom = leaving ? await leavingAllowedAt(db, orgId, self) : null;
      const safeOwners = await protectedEarlierOwners(db, orgId);
      const list = ids.map(personId => {
        const row = rows.find(item => item.person_id === personId);
        const refuse = (blocked: MemberChangeBlock) => ({ personId, role: row?.role ?? null, joinedAt: row?.joined_at.toISOString() ?? null, blocked,
          invitationsWithdrawn: 0, stopsManagingApps: false, unitsLeft: [], companyAccess: [], entryEnds: [] });
        if (!row) return refuse('not_a_member');
        if (personId === self && (ids.length > 1 || change !== 'remove')) return refuse('yourself');
        if (personId !== self && viewerRole !== 'owner' && (change !== 'remove' || row.role !== 'member')) return refuse('permission');
        if (change === row.role) return refuse('no_change');
        if (change !== 'remove' && !row.active) return refuse('person_unavailable');
        if (row.role === 'owner' && change !== 'owner') {
          if (![...owners].some(owner => owner !== personId)) return refuse('last_owner');
          if (personId !== self && safeOwners.includes(personId)) return refuse('earlier_owner');
          owners.delete(personId);
        }
        if (personId === self && replace) return refuse('managers_required');
        if (change === 'owner') owners.add(personId);
        const invitationsWithdrawn = change === 'owner' ? 0 : row.administrator_invitations + (change === 'administrator' ? 0 : row.member_invitations);
        return { personId, role: row.role, joinedAt: row.joined_at.toISOString(), blocked: null, invitationsWithdrawn,
          stopsManagingApps: apps.length > 0 && row.role !== 'member' && (change === 'remove' || change === 'member'),
          unitsLeft: units.filter(unit => unit.person_id === personId).map(unit => unit.name),
          companyAccess: access.filter(entry => entry.person_id === personId).map(({ application, permission }) => ({ application, permission })),
          entryEnds: entry.filter(item => item.person_id === personId).map(item => item.name) };
      });
      return { contract: memberChangesContract, organizationId: orgId.toLowerCase(), viewerRole, change, people: list,
        // OWN-006: allowed, and the organization then has a date for naming another.
        ...(ownersBefore > 1 && owners.size === 1 ? { oneOwnerLeft: true } : {}),
        ...(leavesFrom ? { leavesFrom: leavesFrom.toISOString() } : {}),
        organizationApps: { total: apps[0]?.total ?? 0, names: apps.map(app => app.name) } };
    });
  }

  /** Nothing changes unless every person can be changed when it starts. Each
   * person is then a separate transaction, so a change made meanwhile by
   * someone else stops only that person, and the answer names each result. */
  async apply(actor: string, orgId: string, input: unknown, auth?: AuthenticatedSubject) {
    const { change, people: ids, roles } = parseMemberChangeBody(input);
    const preview = await this.preview(actor, orgId, change, ids, auth);
    if (preview.people.some((item, index) => item.role !== null && item.role !== roles[index] && item.blocked !== 'no_change')) return fail(409, 'stale_member_role');
    const blocked = preview.people.find(item => item.blocked !== null);
    if (blocked) return fail(409, blocked.blocked === 'last_owner' || blocked.blocked === 'managers_required' ? blocked.blocked : 'member_change_blocked');
    const results: { personId: string; status: 'changed' | 'not_changed'; error?: string }[] = [];
    for (const [index, personId] of ids.entries()) {
      try {
        if (change === 'remove') await this.organizations.leaveOrRemove(actor, orgId, personId, auth);
        else await this.organizations.changeRole(actor, orgId, personId, change, auth, roles[index]);
        results.push({ personId, status: 'changed' });
      } catch (error) {
        // For one person the refusal is the whole answer. For several it must not hide what did change.
        if (ids.length === 1) throw error;
        results.push({ personId, status: 'not_changed', error: error instanceof OrganizationError ? error.code : 'change_unconfirmed' });
      }
    }
    return { contract: memberChangesContract, organizationId: orgId.toLowerCase(), change, results };
  }
}
