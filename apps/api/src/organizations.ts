import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { AuthenticatedSubject } from './auth.js';
import { isCurrentPersonAuthentication } from './identity.js';
import { lockRequestClientAuthentication, RequestAuthenticationError } from './request-authentication.js';
import { choiceAppliesTo, chosenMemberships, latestOrganizationChoice, organizationChoicePath } from './organization-choice-rules.js';
import { organizationProfile, organizationProfileColumns, type OrganizationProfileChange, type OrganizationProfileInput,
  type OrganizationProfileRow } from './organization-profile.js';
import { limitToOrganization } from './company-scope.js';
import { recordDeparture } from './organization-departures.js';
import { mustNameReplacement, protectedEarlierOwners } from './organization-managers.js';
import { secondOwnerDueSql } from './organization-owners.js';
import { shownReason } from './organization-suspension.js';
import { saveMemberName, type MemberListVisibility } from './organization-member-names.js';

export type OrganizationRole = 'owner' | 'administrator' | 'member';
export class OrganizationError extends Error {
  constructor(public readonly status: number, public readonly code: string) { super(code); }
}
const fail = (status: number, code: string): never => { throw new OrganizationError(status, code); };
export const validId = (id: unknown): id is string => typeof id === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
const inviteRole = (role: unknown): role is 'administrator' | 'member' =>
  role === 'administrator' || role === 'member';
const organizationRole = (role: unknown): role is OrganizationRole => role === 'owner' || role === 'administrator' || role === 'member';
/** SQL form of the acceptance-time rule in invitation-links.ts for alias `i`. */
const inviterAuthorityPredicate = `EXISTS (SELECT 1 FROM persons ip JOIN organization_memberships im
  ON im.person_id = ip.id AND im.organization_id = i.organization_id AND im.status = 'active'
  WHERE ip.id = i.invited_by AND ip.status = 'active' AND (im.role = 'owner' OR (im.role = 'administrator' AND i.role = 'member')))`;
interface MembershipRow extends OrganizationProfileRow { id: string; name: string; role: OrganizationRole; joined_at: Date; status: 'active' | 'suspended' }
const profiledMembership = (row: MembershipRow) =>
  ({ id: row.id, name: row.name, role: row.role, organizationStatus: row.status, ...organizationProfile(row) });
interface OrganizationPerson { id: string; status: string; session_not_before: string }

export class OrganizationStore {
  constructor(private readonly pool: Pool) {}

  /** Bounded first-party organization views share the existing membership and
   * person locks. A roster page never determines the viewer's own authority. */
  async readWorkspace<T>(personId: string, orgId: string, managerOnly: boolean,
    auth: AuthenticatedSubject | undefined, work: (db: PoolClient, role: OrganizationRole) => Promise<T>, options: { whenFrozen?: boolean } = {}): Promise<T> {
    if (!auth) return fail(401, 'session_ended');
    if (!validId(orgId)) return fail(404, 'organization_not_found');
    return this.transaction(auth, async db => {
      const role = await this.membership(db, orgId, personId, 'share', options.whenFrozen ? 'frozen' : 'active');
      const { person } = await this.people(db, personId, auth);
      if (managerOnly && role === 'member') return fail(403, 'membership_permission_denied');
      const result = await work(db, role);
      await this.current(db, person, auth);
      return result;
    });
  }

  /** Owner or administrator change under the organization's write lock, with the
   * same authentication checks before and after as every other membership writer.
   * `before` only takes locks that come earlier in the lock order. `whenFrozen`
   * is for the few steps that lead to a second owner (OWN-006). */
  async manageWorkspace<T>(personId: string, orgId: string, auth: AuthenticatedSubject | undefined,
    work: (db: PoolClient, role: 'owner' | 'administrator', event: (action: string) => Promise<void>) => Promise<T>,
    options: { before?: (db: PoolClient) => Promise<unknown>; whenFrozen?: boolean } = {}): Promise<T> {
    if (!auth) return fail(401, 'session_ended');
    if (!validId(orgId)) return fail(404, 'organization_not_found');
    return this.transaction(auth, async db => {
      await options.before?.(db);
      const role = await this.membership(db, orgId, personId, 'update', options.whenFrozen ? 'frozen' : 'active');
      const { person } = await this.people(db, personId, auth);
      if (role === 'member') return fail(403, 'membership_permission_denied');
      const result = await work(db, role, action => this.event(db, orgId, personId, action));
      await this.current(db, person, auth);
      return result;
    });
  }

  private async transaction<T>(auth: AuthenticatedSubject | undefined, work: (db: PoolClient) => Promise<T>): Promise<T> {
    const db = await this.pool.connect();
    try {
      await db.query('BEGIN');
      await db.query("SET LOCAL statement_timeout='5000ms'");
      // Token/identity preflight belongs to a different transaction. Fence the
      // calling client before organization/person locks so an invalidated client
      // cannot commit a mutation and only be rejected by the later HTTP read.
      if (auth) {
        try { await lockRequestClientAuthentication(db, auth); }
        catch (error) {
          if (error instanceof RequestAuthenticationError) return fail(error.status, error.code);
          throw error;
        }
      }
      const result = await work(db);
      await db.query('COMMIT');
      return result;
    } catch (error) { await db.query('ROLLBACK'); throw error; }
    finally { db.release(); }
  }

  /** Existing internal callers have no bearer. HTTP callers supply only the
   * verified subject, never authentication fields from a request body. */
  private async current(db: PoolClient, person: OrganizationPerson | undefined, auth?: AuthenticatedSubject, firstParty = true) {
    if (!person) return fail(401, 'session_ended');
    if (person.status !== 'active') return fail(403, 'identity_suspended');
    if (!auth) return;
    if (firstParty && auth.client !== 'accesslobby-web') return fail(403, 'first_party_only');
    const unexpired = () => Number.isSafeInteger(auth.expiresAt) && auth.expiresAt! > Math.floor(Date.now() / 1000);
    if ((firstParty && !auth.sid) || !unexpired() ||
        !isCurrentPersonAuthentication({ sessionNotBefore: Number(person.session_not_before) }, auth)) return fail(401, 'session_ended');
    const link = await db.query('SELECT 1 FROM iam_subject_links WHERE person_id=$1 AND issuer=$2 AND subject=$3 FOR SHARE',
      [person.id, auth.issuer, auth.subject]);
    if (!link.rowCount) return fail(401, 'session_ended');
    if (auth.sid) {
      const revoked = await db.query('SELECT 1 FROM revoked_oidc_sessions WHERE issuer=$1 AND sid=$2 AND expires_at>clock_timestamp() AND ($3::bigint IS NULL OR ended_at>=to_timestamp($3))',
        [auth.issuer, auth.sid, auth.authTime ?? null]);
      if (revoked.rowCount) return fail(401, 'session_ended');
    }
    if (!unexpired()) return fail(401, 'session_ended');
  }

  private async people(db: PoolClient, actor: string, auth?: AuthenticatedSubject, related: string[] = [], firstParty = true) {
    if (!validId(actor)) return fail(401, 'session_ended');
    // Organization writers hold the organization first. Lock every participating
    // person together in UUID order, matching status-transition lock ordering.
    const result = await db.query<OrganizationPerson>(`SELECT id,status,session_not_before FROM persons
      WHERE id=ANY($1::uuid[]) ORDER BY id FOR SHARE`, [[...new Set([actor, ...related])]]);
    const person = result.rows.find(row => row.id === actor.toLowerCase());
    await this.current(db, person, auth, firstParty);
    return { person: person!, people: result.rows };
  }

  private async membership(db: PoolClient, orgId: string, personId: string, lock: 'none' | 'share' | 'update' = 'none',
    allowed: 'active' | 'frozen' | 'suspended' = 'active'): Promise<OrganizationRole> {
    // All writers lock the organization first, so owner changes and invitations serialize.
    const org = await db.query('SELECT status FROM organizations WHERE id = $1' +
      (lock === 'share' ? ' FOR SHARE' : lock === 'update' ? ' FOR UPDATE' : ''), [orgId]);
    if (!org.rowCount || (org.rows[0].status !== 'active' && allowed !== 'suspended' &&
        !(allowed === 'frozen' && (await db.query('SELECT organization_takes_people($1) AS yes', [orgId])).rows[0].yes))) return fail(404, 'organization_not_found');
    const member = await db.query<{ role: OrganizationRole }>(
      "SELECT role FROM organization_memberships WHERE organization_id = $1 AND person_id = $2 AND status = 'active'",
      [orgId, personId]
    );
    if (!member.rows[0]) return fail(404, 'organization_not_found');
    // SEC-008: from here to the end of the transaction the database shows only this organization.
    await limitToOrganization(db, orgId);
    return member.rows[0].role;
  }

  private async event(db: PoolClient, orgId: string, actor: string, action: string, target?: string) {
    await db.query('INSERT INTO organization_events (organization_id, actor_person_id, target_person_id, action) VALUES ($1,$2,$3,$4)',
      [orgId, actor, target ?? null, action]);
  }

  async list(personId: string, auth?: AuthenticatedSubject) {
    return this.transaction(auth, async db => {
      const { person } = await this.people(db, personId, auth);
      // NOTE-001: a guest or supplier sees that, and until when, beside the organization.
      const memberships = await db.query<{ id: string; name: string; role: OrganizationRole; created_at: Date; participant_kind: string | null;
        participant_ends_at: Date | null; second_owner_due: Date | null } & OrganizationProfileRow>(
        `SELECT o.id, o.name, m.role, o.created_at, o.organization_type, o.type_status, o.business_category, x.kind AS participant_kind,
            x.ends_at AS participant_ends_at, CASE WHEN m.role = 'owner' THEN ${secondOwnerDueSql} END AS second_owner_due
          FROM organization_memberships m JOIN organizations o ON o.id = m.organization_id
          LEFT JOIN organization_membership_periods p ON p.organization_id = m.organization_id AND p.person_id = m.person_id AND p.ended_at IS NULL
          LEFT JOIN organization_external_participants x ON x.term_id = p.id AND x.ended_at IS NULL
          WHERE m.person_id = $1 AND m.status = 'active' AND o.status = 'active' ORDER BY o.name, o.id`,
        [personId]);
      // Invitations sent to this person's ID, and those sent to the verified
      // address of this sign-in (INV-001). Joined organizations are left out
      // of the second kind: the inviter could not know the person had joined.
      const invitations = await db.query<{ id: string; organizationId: string; organizationName: string; role: string; expiresAt: string;
        inviterName: string | null; created_at: Date } & OrganizationProfileRow>(
        `SELECT i.id, i.organization_id AS "organizationId", o.name AS "organizationName", i.role, i.expires_at AS "expiresAt",
            i.inviter_name AS "inviterName", o.created_at, o.organization_type, o.type_status, o.business_category FROM (
            SELECT id, organization_id, role, invited_by, inviter_name, expires_at, created_at FROM organization_invitations
              WHERE invited_person_id = $1 AND status = 'pending'
            UNION ALL SELECT e.id, e.organization_id, e.role, e.invited_by, e.inviter_name, e.expires_at, e.created_at FROM organization_email_invitations e
              WHERE e.email = $2::text AND e.status = 'pending' AND NOT EXISTS (SELECT 1 FROM organization_memberships em
                WHERE em.organization_id = e.organization_id AND em.person_id = $1 AND em.status = 'active')) i
          JOIN organizations o ON o.id = i.organization_id WHERE i.expires_at > clock_timestamp() AND organization_takes_people(o.id)
            AND ${inviterAuthorityPredicate} ORDER BY i.created_at LIMIT 1000`,
        [personId, auth?.verifiedEmail ?? null]);
      // ORG-003: a suspended organization is named, so that it doesn't just disappear. It is never a context to act in.
      const suspended = await db.query<{ id: string; name: string; role: OrganizationRole; since: Date | null; frozen: boolean }>(`SELECT o.id,o.name,m.role,
          organization_takes_people(o.id) AS frozen,CASE WHEN organization_takes_people(o.id) THEN o.owners_frozen_at
            ELSE (SELECT max(c.changed_at) FROM organization_standing_changes c WHERE c.organization_id=o.id) END AS since
        FROM organization_memberships m JOIN organizations o ON o.id=m.organization_id
        WHERE m.person_id=$1 AND m.status='active' AND o.status='suspended' ORDER BY o.name,o.id`, [personId]);
      await this.current(db, person, auth);
      // INV-002: what tells two organizations with the same name apart. Additive fields.
      const facts = (row: { created_at: Date } & OrganizationProfileRow) => ({ ...organizationProfile(row), createdAt: row.created_at.toISOString() });
      return { person: { id: personId }, contexts: [{ type: 'personal' as const },
        ...memberships.rows.map(row => ({ type: 'organization' as const, id: row.id, name: row.name, role: row.role, ...facts(row),
          ...(row.second_owner_due ? { secondOwnerDueAt: row.second_owner_due.toISOString() } : {}),
          ...(row.participant_kind && row.participant_ends_at ? { participation: { kind: row.participant_kind, endsAt: row.participant_ends_at.toISOString() } } : {}) }))],
        invitations: invitations.rows.map(row => ({ id: row.id, organizationId: row.organizationId, organizationName: row.organizationName,
          role: row.role, expiresAt: row.expiresAt, inviterName: row.inviterName, organization: facts(row) })),
        suspendedOrganizations: suspended.rows.map(row => ({ id: row.id, name: row.name, role: row.role, since: row.since?.toISOString() ?? null,
          ...(row.frozen ? { frozen: true as const } : {}) })) };
    });
  }

  /** ORG-003: what a member may know while the organization is suspended. Only people who run it see why. */
  async standing(personId: string, orgId: string, auth: AuthenticatedSubject) {
    return this.transaction(auth, async db => {
      const role = await this.membership(db, orgId, personId, 'share', 'suspended');
      const { person } = await this.people(db, personId, auth);
      const row = (await db.query<{ id: string; name: string; status: 'active' | 'suspended'; reason: string | null; changed_at: Date | null;
        frozen_at: Date | null }>(`SELECT o.id,o.name,o.status,c.reason,c.changed_at,
          CASE WHEN o.status='suspended' AND organization_takes_people(o.id) THEN o.owners_frozen_at END AS frozen_at FROM organizations o LEFT JOIN LATERAL (SELECT reason,changed_at
          FROM organization_standing_changes WHERE organization_id=o.id ORDER BY version DESC LIMIT 1) c ON true WHERE o.id=$1`, [orgId])).rows[0]!;
      // OWN-006: an owner chooses the second owner from the people who are already here.
      const candidates = !row.frozen_at || role !== 'owner' ? [] : (await db.query<{ id: string; role: OrganizationRole; name: string | null }>(
        `SELECT m.person_id AS id,m.role,n.name FROM organization_memberships m JOIN persons p ON p.id=m.person_id AND p.status='active'
          LEFT JOIN organization_member_names n ON n.organization_id=m.organization_id AND n.person_id=m.person_id
          WHERE m.organization_id=$1 AND m.status='active' AND m.role<>'owner' ORDER BY m.role,lower(n.name),m.person_id LIMIT 100`, [orgId])).rows;
      await this.current(db, person, auth);
      const suspended = row.status === 'suspended';
      if (row.frozen_at) return { contract: 'accesslobby.organization-standing.v0.1' as const, organization: { id: row.id, name: row.name, role, status: row.status,
        since: row.frozen_at.toISOString(), reason: null, frozen: { candidates: candidates.map(item => ({ personId: item.id, role: item.role, name: item.name })) } } };
      return { contract: 'accesslobby.organization-standing.v0.1' as const, organization: { id: row.id, name: row.name, role, status: row.status,
        since: suspended ? row.changed_at?.toISOString() ?? null : null,
        reason: suspended && role !== 'member' ? shownReason(row.reason) : null } };
    });
  }

  /** Self-scoped peer projection. v0.1 rows stay exactly id/name/role and
   * omit suspended organizations. v0.2 (opt-in) adds the organisation profile
   * and organizationStatus, and includes suspended organizations so a peer can
   * show an honest state; a suspended organization confers no authority to act. */
  async activeMemberships(personId: string, auth?: AuthenticatedSubject): Promise<{ id: string; name: string; role: OrganizationRole }[]>;
  async activeMemberships(personId: string, auth: AuthenticatedSubject | undefined, withProfile: true):
    Promise<({ id: string; name: string; role: OrganizationRole; organizationStatus: 'active' | 'suspended' } & ReturnType<typeof organizationProfile>)[]>;
  async activeMemberships(personId: string, auth?: AuthenticatedSubject, withProfile = false) {
    const { rows } = await this.memberships(personId, auth, withProfile);
    return rows.map(row => withProfile ? profiledMembership(row) : { id: row.id, name: row.name, role: row.role });
  }

  /** v0.3 (ORG-001): only the organization the person chose for this app, and nothing until they choose. */
  async sharedOrganization(personId: string, auth: AuthenticatedSubject) {
    const { state, rows } = await this.memberships(personId, auth, true);
    return { choice: { state, path: organizationChoicePath(auth.client) }, organizations: state === 'chosen' ? rows.map(profiledMembership) : [] };
  }

  private memberships(personId: string, auth: AuthenticatedSubject | undefined, withSuspended: boolean) {
    return this.transaction(auth, async db => {
      const { person } = await this.people(db, personId, auth, [], false);
      const result = await db.query<MembershipRow>(
        `SELECT o.id, o.name, m.role, m.joined_at, o.status, o.organization_type, o.type_status, o.business_category FROM organization_memberships m
          JOIN organizations o ON o.id = m.organization_id WHERE m.person_id = $1 AND m.status = 'active'
          AND (o.status = 'active' OR ($2::boolean AND o.status = 'suspended')) ORDER BY o.name, o.id`, [personId, withSuspended]);
      // Every contract version respects the person's choice for the calling app.
      const choice = choiceAppliesTo(auth) ? await latestOrganizationChoice(db, personId, auth.client) : null;
      await this.current(db, person, auth, false);
      return chosenMemberships(result.rows, choice);
    });
  }

  async create(personId: string, input: unknown, auth?: AuthenticatedSubject,
    profile: OrganizationProfileInput = { organizationType: null, businessCategory: null }, memberName: string | null = null) {
    const name = typeof input === 'string' ? input.trim() : '';
    if (name.length < 2 || name.length > 120 || /[\x00-\x1f\x7f]/.test(name)) return fail(400, 'invalid_organization_name');
    return this.transaction(auth, async db => {
      const { person } = await this.people(db, personId, auth);
      const id = randomUUID(), type = profile.organizationType;
      // The creator becomes the first owner, so a type supplied at creation is
      // declared by that owner and is always self-described.
      await db.query(`INSERT INTO organizations (id, name, created_by, organization_type, business_category, type_status,
        type_declared_by, type_declared_at) VALUES ($1,$2,$3,$4,$5,'self_described',$6,CASE WHEN $4::text IS NULL THEN NULL ELSE clock_timestamp() END)`,
      [id, name, personId, type, profile.businessCategory, type === null ? null : personId]);
      await db.query("INSERT INTO organization_memberships (organization_id, person_id, role, status) VALUES ($1,$2,'owner','active')", [id, personId]);
      if (memberName) await saveMemberName(db, id, personId, memberName);
      await this.event(db, id, personId, 'organization.created', personId);
      if (type !== null) await this.event(db, id, personId, 'organization.type_declared');
      if (profile.businessCategory !== null) await this.event(db, id, personId, 'organization.category_changed');
      await this.current(db, person, auth);
      return { id, name, role: 'owner' as const, organizationType: type, typeStatus: 'self_described' as const,
        businessCategory: profile.businessCategory };
    });
  }

  /** Owner-only. Changing the type always returns it to self_described; the
   * category is a separate, unverified description. Unchanged fields write nothing.
   * With `expected`, a change made from an older view is refused, unless the
   * record already holds what was asked for (a repeated submission). */
  async updateProfile(actor: string, orgId: string, input: OrganizationProfileChange, auth?: AuthenticatedSubject) {
    return this.transaction(auth, async db => {
      if (await this.membership(db, orgId, actor, 'update') !== 'owner') return fail(403, 'membership_permission_denied');
      const { person } = await this.people(db, actor, auth);
      const current = (await db.query<OrganizationProfileRow>(`SELECT ${organizationProfileColumns} FROM organizations WHERE id = $1`, [orgId])).rows[0];
      if (!current) return fail(404, 'organization_not_found');
      const typeChanged = current.organization_type !== input.organizationType,
        categoryChanged = current.business_category !== input.businessCategory;
      if (input.expected && (typeChanged || categoryChanged) && (current.organization_type !== input.expected.organizationType ||
          current.business_category !== input.expected.businessCategory)) return fail(409, 'stale_organization_profile');
      if (typeChanged) {
        await db.query(`UPDATE organizations SET organization_type = $2, type_status = 'self_described',
          type_declared_by = CASE WHEN $2::text IS NULL THEN NULL ELSE $3::uuid END,
          type_declared_at = CASE WHEN $2::text IS NULL THEN NULL ELSE clock_timestamp() END WHERE id = $1`,
        [orgId, input.organizationType, actor]);
        await this.event(db, orgId, actor, input.organizationType === null ? 'organization.type_cleared' : 'organization.type_declared');
      }
      if (categoryChanged) {
        await db.query('UPDATE organizations SET business_category = $2 WHERE id = $1', [orgId, input.businessCategory]);
        await this.event(db, orgId, actor, 'organization.category_changed');
      }
      const saved = (await db.query<OrganizationProfileRow>(`SELECT ${organizationProfileColumns} FROM organizations WHERE id = $1`, [orgId])).rows[0]!;
      await this.current(db, person, auth);
      return { organizationId: orgId.toLowerCase(), ...organizationProfile(saved), changed: typeChanged || categoryChanged };
    });
  }

  async detail(personId: string, orgId: string, auth?: AuthenticatedSubject) {
    return this.transaction(auth, async db => {
      // Writers lock this row FOR UPDATE before changing membership. Keep the
      // share lock until roster and invitations are read so removal cannot race disclosure.
      const role = await this.membership(db, orgId, personId, 'share');
      const { person } = await this.people(db, personId, auth);
      const org = await db.query<{ id: string; name: string; member_list_visibility: MemberListVisibility } & OrganizationProfileRow>(
        `SELECT id, name, member_list_visibility, ${organizationProfileColumns} FROM organizations WHERE id = $1`, [orgId]);
      const limited = role === 'member' && org.rows[0]!.member_list_visibility === 'managers';
      const members = await db.query<{ personId: string; role: OrganizationRole }>(
        "SELECT person_id AS \"personId\", role FROM organization_memberships WHERE organization_id = $1 AND status = 'active' AND (NOT $2::boolean OR role <> 'member' OR person_id = $3) ORDER BY joined_at, person_id",
        [orgId, limited, personId]);
      const invitations = role === 'member' ? [] : (await db.query(
        "SELECT id, invited_person_id AS \"personId\", role, expires_at AS \"expiresAt\" FROM organization_invitations WHERE organization_id = $1 AND status = 'pending' AND expires_at > clock_timestamp() ORDER BY created_at", [orgId])).rows;
      await this.current(db, person, auth);
      const row = org.rows[0]!;
      return { id: row.id, name: row.name, ...organizationProfile(row), role, members: members.rows, invitations };
    });
  }

  async invite(actor: string, orgId: string, target: unknown, role: unknown, auth?: AuthenticatedSubject, inviterName: string | null = null) {
    if (!validId(target) || !inviteRole(role)) return fail(400, 'invalid_invitation');
    if (actor.toLowerCase() === target.toLowerCase()) return fail(400, 'cannot_invite_self');
    return this.transaction(auth, async db => {
      const actorRole = await this.membership(db, orgId, actor, 'update', 'frozen');
      const { person: currentActor, people } = await this.people(db, actor, auth, [target]);
      if (actorRole === 'member' || (role === 'administrator' && actorRole !== 'owner')) return fail(403, 'membership_permission_denied');
      if (people.find(person => person.id === target.toLowerCase())?.status !== 'active') return fail(404, 'person_not_found');
      const active = await db.query("SELECT 1 FROM organization_memberships WHERE organization_id = $1 AND person_id = $2 AND status = 'active'", [orgId, target]);
      if (active.rows[0]) return fail(409, 'already_a_member');
      await db.query("UPDATE organization_invitations SET status = 'revoked', decided_at = clock_timestamp() WHERE organization_id = $1 AND invited_person_id = $2 AND status = 'pending' AND expires_at <= clock_timestamp()", [orgId, target]);
      const id = randomUUID();
      try {
        await db.query("INSERT INTO organization_invitations (id, organization_id, invited_person_id, invited_by, role, status, expires_at, inviter_name) VALUES ($1,$2,$3,$4,$5,'pending',clock_timestamp() + interval '7 days',$6)", [id, orgId, target, actor, role, inviterName]);
      } catch (error) {
        if ((error as { code?: string }).code === '23505') return fail(409, 'invitation_pending');
        throw error;
      }
      await this.event(db, orgId, actor, 'invitation.created', target);
      await this.current(db, currentActor, auth);
      return { id, organizationId: orgId, personId: target, role };
    });
  }

  async revoke(actor: string, orgId: string, invitationId: string, auth?: AuthenticatedSubject) {
    return this.transaction(auth, async db => {
      const role = await this.membership(db, orgId, actor, 'update', 'frozen');
      const { person } = await this.people(db, actor, auth);
      if (role === 'member') return fail(403, 'membership_permission_denied');
      const row = await db.query<{ invited_person_id: string; role: string }>(
        "SELECT invited_person_id, role FROM organization_invitations WHERE id = $1 AND organization_id = $2 AND status = 'pending' FOR UPDATE", [invitationId, orgId]);
      if (!row.rows[0]) return fail(404, 'invitation_not_found');
      if (role !== 'owner' && row.rows[0].role === 'administrator') return fail(403, 'membership_permission_denied');
      await db.query("UPDATE organization_invitations SET status = 'revoked', decided_at = now() WHERE id = $1", [invitationId]);
      await this.event(db, orgId, actor, 'invitation.revoked', row.rows[0].invited_person_id);
      await this.current(db, person, auth);
      return { revoked: true };
    });
  }

  /** With `expectedRole`, a change made from an older view is refused, unless
   * the person already has the role asked for (a repeated submission). */
  async changeRole(actor: string, orgId: string, target: string, role: unknown, auth?: AuthenticatedSubject, expectedRole?: unknown) {
    if (!validId(target) || !organizationRole(role) || (expectedRole !== undefined && !organizationRole(expectedRole))) return fail(400, 'invalid_role');
    return this.transaction(auth, async db => {
      // OWN-006: while the organization is frozen, making somebody owner is the one change of role that works.
      if (await this.membership(db, orgId, actor, 'update', role === 'owner' ? 'frozen' : 'active') !== 'owner') return fail(403, 'membership_permission_denied');
      const member = await db.query<{ role: OrganizationRole }>(
        "SELECT role FROM organization_memberships WHERE organization_id = $1 AND person_id = $2 AND status = 'active'", [orgId, target]);
      if (!member.rows[0]) return fail(404, 'member_not_found');
      if (expectedRole !== undefined && member.rows[0].role !== expectedRole && member.rows[0].role !== role) return fail(409, 'stale_member_role');
      const owners = member.rows[0].role === 'owner' && role !== 'owner' ? await this.otherOwners(db, orgId, target) : [];
      const { person, people } = await this.people(db, actor, auth, [target, ...owners]);
      if (people.find(person => person.id === target.toLowerCase())?.status !== 'active') return fail(404, 'member_not_found');
      if (member.rows[0].role === 'owner' && role !== 'owner') this.requireAnotherOwner(people, owners);
      const self = actor.toLowerCase() === target.toLowerCase();
      if (role !== 'owner' && !self && (await protectedEarlierOwners(db, orgId)).includes(target.toLowerCase())) return fail(409, 'earlier_owner_protected');
      if (role === 'member' && self && await mustNameReplacement(db, orgId, target, member.rows[0].role, true)) return fail(409, 'managers_required');
      await db.query('UPDATE organization_memberships SET role = $3 WHERE organization_id = $1 AND person_id = $2', [orgId, target, role]);
      await this.event(db, orgId, actor, `membership.role.${role}`, target);
      await this.revokeIssuedInvitations(db, orgId, actor, target, role === 'owner' ? [] : role === 'administrator' ? ['administrator'] : ['administrator', 'member']);
      await this.current(db, person, auth);
      return { personId: target, role };
    });
  }

  /** A pending invitation must not outlive the authority that issued it. The
   * caller holds the organization row FOR UPDATE, which every invitation writer
   * takes first. Acceptance also rechecks, covering inviter suspension and rows
   * stored before this revocation existed. */
  async revokeIssuedInvitations(db: PoolClient, orgId: string, actor: string, inviter: string, roles: string[]) {
    if (!roles.length) return;
    const revoked = await db.query<{ invited_person_id: string }>(`UPDATE organization_invitations SET status = 'revoked', decided_at = clock_timestamp()
      WHERE organization_id = $1 AND invited_by = $2 AND status = 'pending' AND role = ANY($3::text[])
      RETURNING invited_person_id`, [orgId, inviter, roles]);
    for (const row of [...revoked.rows].sort((a, b) => a.invited_person_id.localeCompare(b.invited_person_id))) {
      await this.event(db, orgId, actor, 'invitation.revoked', row.invited_person_id);
    }
    const byEmail = await db.query(`UPDATE organization_email_invitations SET status = 'revoked', decided_at = clock_timestamp()
      WHERE organization_id = $1 AND invited_by = $2 AND status = 'pending' AND role = ANY($3::text[])`, [orgId, inviter, roles]);
    for (let i = 0; i < (byEmail.rowCount ?? 0); i++) await this.event(db, orgId, actor, 'invitation.revoked');
  }

  private async otherOwners(db: PoolClient, orgId: string, personId: string): Promise<string[]> {
    return (await db.query<{ person_id: string }>("SELECT person_id FROM organization_memberships WHERE organization_id=$1 AND person_id<>$2 AND role='owner' AND status='active' ORDER BY person_id", [orgId, personId])).rows.map(row => row.person_id);
  }

  private requireAnotherOwner(people: OrganizationPerson[], owners: string[]) {
    if (!people.some(person => owners.includes(person.id) && person.status === 'active')) return fail(409, 'last_owner');
  }

  /** SCIM-001: the company's own staff directory stopped this person. The caller
   * holds the organization row FOR UPDATE and has checked the import key.
   * An owner is never removed this way, so a key cannot take over or empty an organization. */
  async removeByDirectory(db: PoolClient, orgId: string, keyOwner: string, target: string): Promise<'removed' | 'not_a_member' | 'owner'> {
    await this.people(db, target, undefined, [keyOwner]).catch(error => {
      // A suspended person can still be removed; only the locks matter here.
      if (!(error instanceof OrganizationError) || error.code !== 'identity_suspended') throw error;
    });
    const role = (await db.query<{ role: OrganizationRole }>(
      "SELECT role FROM organization_memberships WHERE organization_id = $1 AND person_id = $2 AND status = 'active'", [orgId, target])).rows[0]?.role;
    if (!role) return 'not_a_member';
    if (role === 'owner') return 'owner';
    await db.query("UPDATE organization_memberships SET status = 'removed', ended_at = now() WHERE organization_id = $1 AND person_id = $2", [orgId, target]);
    await this.event(db, orgId, keyOwner, 'membership.removed', target);
    await this.event(db, orgId, keyOwner, 'staff_import.removed', target);
    await recordDeparture(db, orgId, keyOwner, target, 'removed');
    await this.revokeIssuedInvitations(db, orgId, keyOwner, target, ['administrator', 'member']);
    return 'removed';
  }

  async leaveOrRemove(actor: string, orgId: string, target: string, auth?: AuthenticatedSubject) {
    if (!validId(target)) return fail(400, 'invalid_member');
    return this.transaction(auth, async db => {
      // ORG-003: anyone may leave a suspended organization; nobody can be removed from one.
      const actorRole = await this.membership(db, orgId, actor, 'update', actor.toLowerCase() === target.toLowerCase() ? 'suspended' : 'active');
      const member = await db.query<{ role: OrganizationRole }>(
        "SELECT role FROM organization_memberships WHERE organization_id = $1 AND person_id = $2 AND status = 'active'", [orgId, target]);
      if (!member.rows[0]) return fail(404, 'member_not_found');
      if (actor.toLowerCase() !== target.toLowerCase() && (actorRole === 'member' || (actorRole !== 'owner' && member.rows[0].role !== 'member'))) return fail(403, 'membership_permission_denied');
      const owners = member.rows[0].role === 'owner' ? await this.otherOwners(db, orgId, target) : [];
      const { person, people } = await this.people(db, actor, auth, [target, ...owners]);
      if (member.rows[0].role === 'owner') this.requireAnotherOwner(people, owners);
      const status = actor.toLowerCase() === target.toLowerCase() ? 'left' : 'removed';
      if (status === 'removed' && (await protectedEarlierOwners(db, orgId)).includes(target.toLowerCase())) return fail(409, 'earlier_owner_protected');
      if (status === 'left' && await mustNameReplacement(db, orgId, target, member.rows[0].role, false)) return fail(409, 'managers_required');
      await db.query('UPDATE organization_memberships SET status = $3, ended_at = now() WHERE organization_id = $1 AND person_id = $2', [orgId, target, status]);
      await this.event(db, orgId, actor, `membership.${status}`, target);
      await recordDeparture(db, orgId, actor, target, status);
      await this.revokeIssuedInvitations(db, orgId, actor, target, ['administrator', 'member']);
      await this.current(db, person, auth);
      return { personId: target, status };
    });
  }
}
