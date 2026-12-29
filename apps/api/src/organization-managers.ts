import type { PoolClient } from 'pg';
import type { AuthenticatedSubject } from './auth.js';
import { OrganizationError, type OrganizationRole, type OrganizationStore } from './organizations.js';

/**
 * OWN-004. A company of three people or more has an owner and at least two more
 * people who can manage it; further owners count as such people. The database
 * (migration 098) keeps `organizations.managers_due_at`: the date by which a
 * company that has fewer must name them. Nobody loses access when it passes;
 * the company only cannot add apps until it has named them.
 */
export const managersPolicy = Object.freeze({
  /** Below this many people, guests and suppliers not counted, it is advice only. */
  fromPeople: 3,
  /** Owners and administrators together. */
  managers: 3,
  /** An administrator who cannot name a replacement may leave this long after announcing it. */
  leavingDays: 14,
});
export const leavingContract = 'accesslobby.organization-leaving.v0.1' as const;
const fail = (status: number, code: string): never => { throw new OrganizationError(status, code); };

const ownPeople = `organization_memberships m WHERE m.organization_id=$1 AND m.status='active'
  AND NOT EXISTS (SELECT 1 FROM organization_membership_periods p JOIN organization_external_participants x ON x.term_id=p.id
    WHERE p.organization_id=m.organization_id AND p.person_id=m.person_id AND p.ended_at IS NULL AND x.ended_at IS NULL)`;

export interface ManagerCount { people: number; managers: number; owners: number }
export async function countManagers(db: PoolClient, organizationId: string): Promise<ManagerCount> {
  return (await db.query<ManagerCount>(`SELECT count(*)::int AS people,count(*) FILTER (WHERE m.role IN ('owner','administrator'))::int AS managers,
    count(*) FILTER (WHERE m.role='owner')::int AS owners FROM ${ownPeople}`, [organizationId])).rows[0]!;
}
/** How many people still have to be made owner or administrator. */
export const managersMissing = (count: ManagerCount) => count.people < managersPolicy.fromPeople ? 0 : Math.max(0, managersPolicy.managers - count.managers);

/** When this administrator may leave although the company then has too few, or null when they announced nothing. */
export async function leavingAllowedAt(db: PoolClient, organizationId: string, personId: string): Promise<Date | null> {
  return (await db.query<{ at: Date | null }>(`SELECT leaving_announced_at+make_interval(days=>$3) AS at FROM organization_memberships
    WHERE organization_id=$1 AND person_id=$2 AND status='active' AND leaving_announced_at>=joined_at`,
  [organizationId, personId, managersPolicy.leavingDays])).rows[0]?.at ?? null;
}

/** Whether this owner or administrator giving up their own part would leave too few. Removing somebody else is always possible. */
export async function mustNameReplacement(db: PoolClient, organizationId: string, personId: string, role: OrganizationRole, stays: boolean): Promise<boolean> {
  if (role === 'member') return false;
  // ORG-003: nobody can be named while the company is suspended, so nobody is held there either.
  if (!(await db.query("SELECT 1 FROM organizations WHERE id=$1 AND status='active'", [organizationId])).rowCount) return false;
  const now = await countManagers(db, organizationId);
  if (!managersMissing({ ...now, people: now.people - (stays ? 0 : 1), managers: now.managers - 1 })) return false;
  // An owner can name somebody at any time. An administrator cannot, so after the announced time they may go.
  const allowed = role === 'administrator' && !stays ? await leavingAllowedAt(db, organizationId, personId) : null;
  return !allowed || allowed.getTime() > Date.now();
}

/** OWN-003: owners from before a rescue. Until they can no longer undo it, only they themselves can end or lower their part. */
export async function protectedEarlierOwners(db: PoolClient, organizationId: string): Promise<string[]> {
  return (await db.query<{ id: string }>(`SELECT DISTINCT unnest(earlier_owners) AS id FROM organization_owner_requests
    WHERE organization_id=$1 AND status='completed' AND undo_until>clock_timestamp()`, [organizationId])).rows.map(row => row.id);
}

/** For everything that gives a company another app. The caller has checked that the actor manages it. */
export async function managersInTime(db: PoolClient, organizationId: string): Promise<boolean> {
  return !(await db.query('SELECT 1 FROM organizations WHERE id=$1 AND managers_due_at<=clock_timestamp()', [organizationId])).rowCount;
}

export class OrganizationLeavingStore {
  constructor(private readonly organizations: OrganizationStore) {}

  /** Body `{ "announce": true }`, or false to take it back. For administrators only: an owner names somebody instead. */
  async announce(actor: string, orgId: string, input: unknown, auth?: AuthenticatedSubject) {
    const announce = (input as { announce?: unknown } | null)?.announce;
    if (typeof announce !== 'boolean' || Object.keys(input as object).length !== 1) return fail(400, 'invalid_leaving');
    return this.organizations.manageWorkspace(actor, orgId, auth, async (db, role, event) => {
      if (role !== 'administrator') return fail(409, 'owner_names_replacement');
      const before = await leavingAllowedAt(db, orgId, actor), changed = announce !== (before !== null);
      if (changed) {
        await db.query(`UPDATE organization_memberships SET leaving_announced_at=CASE WHEN $3 THEN clock_timestamp() END
          WHERE organization_id=$1 AND person_id=$2`, [orgId, actor, announce]);
        await event(announce ? 'membership.leaving_announced' : 'membership.leaving_withdrawn');
      }
      return { contract: leavingContract, organizationId: orgId.toLowerCase(), changed,
        leavesFrom: (await leavingAllowedAt(db, orgId, actor))?.toISOString() ?? null };
    });
  }
}
