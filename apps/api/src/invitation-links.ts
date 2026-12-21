import type { Pool, PoolClient } from 'pg';
import type { AuthenticatedSubject } from './auth.js';
import { lockSelfServiceClient, lockSelfServicePerson } from './account-application-access.js';
import { OrganizationError, validId } from './organizations.js';

export const invitationLinkContract = 'accesslobby.invitation-link.v0.1' as const;
const fail = (status: number, code: string): never => { throw new OrganizationError(status, code); };
interface InvitationRow {
  id: string; organization_id: string; organization_name: string; organization_status: string;
  role: 'administrator' | 'member'; status: 'pending' | 'accepted' | 'declined' | 'revoked'; expires_at: Date; decided_at: Date | null;
  invited_by: string;
}

/** The inviter's authority is checked at use, not only at creation: an owner may
 * issue either role and an administrator only member invitations. Removal,
 * departure, demotion or suspension of the inviter leaves the invitation
 * unusable, including invitations stored before this check existed. */
export function inviterMayIssue(role: InvitationRow['role'], inviter: { status: string; role: string | null } | undefined) {
  return inviter?.status === 'active' && (inviter.role === 'owner' || (inviter.role === 'administrator' && role === 'member'));
}

/** IDs locate an invitation; only its authenticated intended person can read or respond. */
export class InvitationLinksStore {
  constructor(private readonly pool: Pool) {}

  private async transaction<T>(actor: AuthenticatedSubject, work: (db: PoolClient) => Promise<T>) {
    const db = await this.pool.connect();
    try {
      await db.query('BEGIN');
      // Acquire the calling-client fence before organization/invitation/person
      // locks, matching app lifecycle and the other first-party transactions.
      await lockSelfServiceClient(db, actor);
      const result = await work(db);
      await db.query('COMMIT');
      return result;
    }
    catch (error) { await db.query('ROLLBACK'); throw error; }
    finally { db.release(); }
  }

  private async invitation(db: PoolClient, personId: string, actor: AuthenticatedSubject, id: string, write: boolean) {
    if (!validId(id)) return fail(404, 'invitation_not_found');
    const lookup = (await db.query<{ organization_id: string }>(
      'SELECT organization_id FROM organization_invitations WHERE id=$1 AND invited_person_id=$2', [id, personId])).rows[0];
    if (!lookup) {
      await lockSelfServicePerson(db, personId, actor);
      return fail(404, 'invitation_not_found');
    }
    // Match every existing organization writer: organization, invitation, person.
    await db.query(`SELECT id FROM organizations WHERE id=$1 FOR ${write ? 'UPDATE' : 'SHARE'}`, [lookup.organization_id]);
    const row = (await db.query<InvitationRow>(`SELECT i.id,i.organization_id,o.name AS organization_name,o.status AS organization_status,
        i.role,i.status,i.expires_at,i.decided_at,i.invited_by FROM organization_invitations i JOIN organizations o ON o.id=i.organization_id
      WHERE i.id=$1 AND i.invited_person_id=$2 FOR ${write ? 'UPDATE' : 'SHARE'} OF i`, [id, personId])).rows[0];
    // Person rows are locked together in UUID order, matching organization
    // writers and status transitions, so the inviter's status stays current.
    if (row) await db.query('SELECT id FROM persons WHERE id=ANY($1::uuid[]) ORDER BY id FOR SHARE', [[personId, row.invited_by]]);
    await lockSelfServicePerson(db, personId, actor);
    if (!row) return fail(404, 'invitation_not_found');
    return row;
  }

  /** Membership writers hold the organization row FOR UPDATE, which this
   * transaction already holds (SHARE or UPDATE), so the inviter's role is stable. */
  private async inviterAuthorized(db: PoolClient, row: InvitationRow) {
    const inviter = (await db.query<{ status: string; role: string | null }>(`SELECT p.status,m.role FROM persons p
      LEFT JOIN organization_memberships m ON m.organization_id=$1 AND m.person_id=p.id AND m.status='active'
      WHERE p.id=$2`, [row.organization_id, row.invited_by])).rows[0];
    return inviterMayIssue(row.role, inviter);
  }

  async get(personId: string, actor: AuthenticatedSubject, id: string) {
    return this.transaction(actor, async db => {
      const row = await this.invitation(db, personId, actor, id, false);
      let alreadyMember = false, authorized = true;
      if (row.organization_status === 'active' && row.status === 'pending') {
        const membership = await db.query(`SELECT 1 FROM organization_memberships
          WHERE organization_id=$1 AND person_id=$2 AND status='active'`, [row.organization_id, personId]);
        alreadyMember = !!membership.rowCount;
        authorized = await this.inviterAuthorized(db, row);
      }
      await lockSelfServicePerson(db, personId, actor);
      // Expiry keeps its own state. An unexpired invitation whose inviter no
      // longer holds the authority is not offered.
      const expired = row.status === 'pending' && row.expires_at.getTime() <= Date.now();
      const unavailableReason = row.organization_status !== 'active' ? 'organization' as const :
        !expired && !authorized ? 'inviter_authority' as const : null;
      const status = unavailableReason ? 'unavailable' as const : expired ? 'expired' as const : row.status;
      const canRespond = status === 'pending' && !alreadyMember;
      // The optional reason is additive: earlier web parsers ignore it.
      return { contract: invitationLinkContract, invitation: { id: row.id, organizationId: row.organization_id,
        organizationName: row.organization_name, role: row.role, status, expiresAt: row.expires_at.toISOString(),
        decidedAt: row.decided_at?.toISOString() ?? null, ...(unavailableReason ? { unavailableReason } : {}) }, canRespond };
    });
  }

  async respond(personId: string, actor: AuthenticatedSubject, id: string, input: unknown) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) return fail(400, 'invalid_invitation_response');
    const body = input as Record<string, unknown>;
    if (Object.keys(body).length !== 1 || !Object.hasOwn(body, 'decision') || (body.decision !== 'accept' && body.decision !== 'decline')) {
      return fail(400, 'invalid_invitation_response');
    }
    return this.transaction(actor, async db => {
      const row = await this.invitation(db, personId, actor, id, true);
      if (row.organization_status !== 'active' || row.status !== 'pending' || row.expires_at.getTime() <= Date.now()) return fail(404, 'invitation_not_found');
      const accept = body.decision === 'accept';
      if (accept) {
        const membership = await db.query(`SELECT 1 FROM organization_memberships
          WHERE organization_id=$1 AND person_id=$2 AND status='active'`, [row.organization_id, personId]);
        if (membership.rowCount) return fail(409, 'already_a_member');
        // Declining remains possible; joining requires the inviter's current authority.
        if (!await this.inviterAuthorized(db, row)) return fail(404, 'invitation_not_found');
      }
      await lockSelfServicePerson(db, personId, actor);
      if (row.expires_at.getTime() <= Date.now()) return fail(404, 'invitation_not_found');
      if (accept) {
        // MEM-001: rejoining starts a new membership term. The earlier term
        // keeps its own role, start and end; the partial unique index allows
        // one active term, so a concurrent accept cannot add a second.
        try {
          await db.query(`INSERT INTO organization_memberships(organization_id,person_id,role,status) VALUES($1,$2,$3,'active')`,
            [row.organization_id, personId, row.role]);
        } catch (error) {
          if ((error as { code?: string }).code === '23505') return fail(409, 'already_a_member');
          throw error;
        }
      }
      await db.query('UPDATE organization_invitations SET status=$2,decided_at=clock_timestamp() WHERE id=$1', [id, accept ? 'accepted' : 'declined']);
      await db.query('INSERT INTO organization_events(organization_id,actor_person_id,target_person_id,action) VALUES($1,$2,$2,$3)',
        [row.organization_id, personId, accept ? 'invitation.accepted' : 'invitation.declined']);
      // In particular, an event-table wait must not commit a response made with
      // authentication that ended during the write. Throwing rolls it all back.
      await lockSelfServicePerson(db, personId, actor);
      if (row.expires_at.getTime() <= Date.now()) return fail(404, 'invitation_not_found');
      return { organizationId: row.organization_id, accepted: accept };
    });
  }
}
