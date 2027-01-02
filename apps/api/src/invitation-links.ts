import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { AuthenticatedSubject } from './auth.js';
import { lockSelfServiceClient, lockSelfServicePerson } from './account-application-access.js';
import { organizationProfile, type OrganizationProfileRow } from './organization-profile.js';
import { parseMemberName, saveMemberName } from './organization-member-names.js';
import { OrganizationError, validId, type OrganizationRole } from './organizations.js';

export const invitationLinkContract = 'accesslobby.invitation-link.v0.1' as const;
export const invitationReportContract = 'accesslobby.invitation-report.v0.1' as const;
/** INV-002: why an invited person reports an invitation. No free text is taken. */
export const invitationReportReasons = ['unknown_sender', 'impersonation', 'unwanted', 'harmful'] as const;
const fail = (status: number, code: string): never => { throw new OrganizationError(status, code); };
interface InvitationRow {
  id: string; organization_id: string; organization_name: string; organization_status: string;
  role: 'administrator' | 'member'; status: 'pending' | 'accepted' | 'declined' | 'revoked'; expires_at: Date; decided_at: Date | null;
  invited_by: string; inviter_name: string | null; organization_created_at: Date;
}
type InvitationFactsRow = InvitationRow & OrganizationProfileRow;
/** Where the invitation is stored: addressed to a person's ID, or to an email address (INV-001). */
type InvitationTable = 'organization_invitations' | 'organization_email_invitations';
/** Who an invitation is for. An email invitation belongs to whoever answered it, and
 * before that only to a sign-in that carries the invited address as verified. */
const recipient: Record<InvitationTable, string> = {
  organization_invitations: 'i.invited_person_id=$2',
  organization_email_invitations: '(i.answered_by=$2 OR (i.answered_by IS NULL AND i.email=$3::text))',
};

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
    const who = () => table === 'organization_invitations' ? [id, personId] : [id, personId, actor.verifiedEmail ?? null];
    let table: InvitationTable = 'organization_invitations';
    const find = async () => (await db.query<{ organization_id: string }>(
      `SELECT i.organization_id FROM ${table} i WHERE i.id=$1 AND ${recipient[table]}`, who())).rows[0];
    let lookup = await find();
    if (!lookup) { table = 'organization_email_invitations'; lookup = await find(); }
    if (!lookup) {
      await lockSelfServicePerson(db, personId, actor);
      return fail(404, 'invitation_not_found');
    }
    // Match every existing organization writer: organization, invitation, person.
    await db.query(`SELECT id FROM organizations WHERE id=$1 FOR ${write ? 'UPDATE' : 'SHARE'}`, [lookup.organization_id]);
    const row = (await db.query<InvitationFactsRow>(`SELECT i.id,i.organization_id,o.name AS organization_name,CASE WHEN organization_takes_people(o.id) THEN 'active' ELSE o.status END AS organization_status,
        i.role,i.status,i.expires_at,i.decided_at,i.invited_by,i.inviter_name,
        o.created_at AS organization_created_at,o.organization_type,o.type_status,o.business_category FROM ${table} i JOIN organizations o ON o.id=i.organization_id
      WHERE i.id=$1 AND ${recipient[table]} FOR ${write ? 'UPDATE' : 'SHARE'} OF i`, who())).rows[0];
    // Person rows are locked together in UUID order, matching organization
    // writers and status transitions, so the inviter's status stays current.
    if (row) await db.query('SELECT id FROM persons WHERE id=ANY($1::uuid[]) ORDER BY id FOR SHARE', [[personId, row.invited_by]]);
    await lockSelfServicePerson(db, personId, actor);
    if (!row) return fail(404, 'invitation_not_found');
    return { ...row, table };
  }

  /** Membership writers hold the organization row FOR UPDATE, which this
   * transaction already holds (SHARE or UPDATE), so the inviter's role is stable. */
  private async inviter(db: PoolClient, row: InvitationRow) {
    return (await db.query<{ status: string; role: OrganizationRole | null }>(`SELECT p.status,m.role FROM persons p
      LEFT JOIN organization_memberships m ON m.organization_id=$1 AND m.person_id=p.id AND m.status='active'
      WHERE p.id=$2`, [row.organization_id, row.invited_by])).rows[0];
  }

  private async inviterAuthorized(db: PoolClient, row: InvitationRow) {
    return inviterMayIssue(row.role, await this.inviter(db, row));
  }

  private async answer(db: PoolClient, row: InvitationRow & { table: InvitationTable }, personId: string, accept: boolean) {
    if (row.table === 'organization_invitations') {
      await db.query('UPDATE organization_invitations SET status=$2,decided_at=clock_timestamp() WHERE id=$1', [row.id, accept ? 'accepted' : 'declined']);
    } else {
      await db.query('UPDATE organization_email_invitations SET status=$2,decided_at=clock_timestamp(),answered_by=$3 WHERE id=$1',
        [row.id, accept ? 'accepted' : 'declined', personId]);
    }
    await db.query('INSERT INTO organization_events(organization_id,actor_person_id,target_person_id,action) VALUES($1,$2,$2,$3)',
      [row.organization_id, personId, accept ? 'invitation.accepted' : 'invitation.declined']);
  }

  /** The company's staff directory asked for this invitation, so it can also end the membership. */
  private async fromStaffImport(db: PoolClient, invitationId: string) {
    return (await db.query('SELECT 1 FROM staff_import_people WHERE invitation_id=$1 AND active LIMIT 1', [invitationId])).rowCount === 1;
  }

  async get(personId: string, actor: AuthenticatedSubject, id: string) {
    return this.transaction(actor, async db => {
      const row = await this.invitation(db, personId, actor, id, false);
      let alreadyMember = false, authorized = true;
      const staffImport = await this.fromStaffImport(db, row.id);
      const inviter = await this.inviter(db, row);
      // INV-002: another organization of this person's with the same name, ignoring case and spacing.
      const facts = (await db.query<{ same_name: boolean; reported: boolean }>(`SELECT
        EXISTS(SELECT 1 FROM organization_memberships m JOIN organizations o ON o.id=m.organization_id
          WHERE m.person_id=$1 AND m.status='active' AND o.status='active' AND o.id<>$2
            AND lower(regexp_replace(btrim(o.name),'\\s+',' ','g'))=lower(regexp_replace(btrim($3::text),'\\s+',' ','g'))) AS same_name,
        EXISTS(SELECT 1 FROM organization_invitation_reports r WHERE r.invitation_id=$4) AS reported`,
      [personId, row.organization_id, row.organization_name, row.id])).rows[0]!;
      if (row.organization_status === 'active' && row.status === 'pending') {
        const membership = await db.query(`SELECT 1 FROM organization_memberships
          WHERE organization_id=$1 AND person_id=$2 AND status='active'`, [row.organization_id, personId]);
        // SCIM-001: someone who joined earlier can still accept, which only links the membership to the company's directory.
        alreadyMember = !!membership.rowCount && !staffImport;
        authorized = inviterMayIssue(row.role, inviter);
      }
      await lockSelfServicePerson(db, personId, actor);
      // Expiry keeps its own state. An unexpired invitation whose inviter no
      // longer holds the authority is not offered.
      const expired = row.status === 'pending' && row.expires_at.getTime() <= Date.now();
      const unavailableReason = row.organization_status !== 'active' ? 'organization' as const :
        !expired && !authorized ? 'inviter_authority' as const : null;
      const status = unavailableReason ? 'unavailable' as const : expired ? 'expired' as const : row.status;
      const canRespond = status === 'pending' && !alreadyMember;
      // Everything after decidedAt is additive: earlier web parsers ignore it.
      return { contract: invitationLinkContract, invitation: { id: row.id, organizationId: row.organization_id,
        organizationName: row.organization_name, role: row.role, status, expiresAt: row.expires_at.toISOString(),
        decidedAt: row.decided_at?.toISOString() ?? null, ...(unavailableReason ? { unavailableReason } : {}),
        organization: { ...organizationProfile(row), createdAt: row.organization_created_at.toISOString() },
        // The name is what the inviter typed. The role is their current one, null once they left.
        inviter: { name: row.inviter_name, role: inviter?.role ?? null }, sameNameAsYours: facts.same_name, reported: facts.reported,
        // SCIM-001: the person must know before accepting that the company's directory can end the membership.
        ...(staffImport ? { staffImport: true as const } : {}) }, canRespond };
    });
  }

  async respond(personId: string, actor: AuthenticatedSubject, id: string, input: unknown) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) return fail(400, 'invalid_invitation_response');
    const body = input as Record<string, unknown>;
    // NAM-001: whoever accepts may also give the name this organization sees.
    if (Object.keys(body).some(key => key !== 'decision' && !(key === 'name' && body.decision === 'accept')) || !Object.hasOwn(body, 'decision') || (body.decision !== 'accept' && body.decision !== 'decline')) {
      return fail(400, 'invalid_invitation_response');
    }
    const name = parseMemberName(body.name);
    return this.transaction(actor, async db => {
      const row = await this.invitation(db, personId, actor, id, true);
      if (row.organization_status !== 'active' || row.status !== 'pending' || row.expires_at.getTime() <= Date.now()) return fail(404, 'invitation_not_found');
      const accept = body.decision === 'accept';
      let alreadyMember = false;
      if (accept) {
        const membership = await db.query(`SELECT 1 FROM organization_memberships
          WHERE organization_id=$1 AND person_id=$2 AND status='active'`, [row.organization_id, personId]);
        if (membership.rowCount && !await this.fromStaffImport(db, row.id)) return fail(409, 'already_a_member');
        alreadyMember = !!membership.rowCount;
        // Declining remains possible; joining requires the inviter's current authority.
        if (!await this.inviterAuthorized(db, row)) return fail(404, 'invitation_not_found');
      }
      await lockSelfServicePerson(db, personId, actor);
      if (row.expires_at.getTime() <= Date.now()) return fail(404, 'invitation_not_found');
      if (accept && !alreadyMember) {
        await db.query(`INSERT INTO organization_memberships(organization_id,person_id,role,status) VALUES($1,$2,$3,'active')
          ON CONFLICT(organization_id,person_id) DO UPDATE SET role=EXCLUDED.role,status='active',joined_at=clock_timestamp(),ended_at=NULL`,
        [row.organization_id, personId, row.role]);
      }
      if (accept && name) await saveMemberName(db, row.organization_id, personId, name);
      await this.answer(db, row, personId, accept);
      // In particular, an event-table wait must not commit a response made with
      // authentication that ended during the write. Throwing rolls it all back.
      await lockSelfServicePerson(db, personId, actor);
      if (row.expires_at.getTime() <= Date.now()) return fail(404, 'invitation_not_found');
      return { organizationId: row.organization_id, accepted: accept };
    });
  }

  /** INV-002. Body `{ "reason": "<code>" }`. Tells AccessLobby's operators, and
   * declines the invitation if it was still waiting. The organization sees
   * only that it was declined. A repeated report changes nothing. */
  async report(personId: string, actor: AuthenticatedSubject, id: string, input: unknown) {
    const body = input as Record<string, unknown> | null;
    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length !== 1 ||
        !(invitationReportReasons as readonly unknown[]).includes(body.reason)) return fail(400, 'invalid_invitation_report');
    return this.transaction(actor, async db => {
      const row = await this.invitation(db, personId, actor, id, true);
      const saved = await db.query(`INSERT INTO organization_invitation_reports(id,invitation_id,organization_id,inviter_person_id,reporter_person_id,reason)
        VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(invitation_id) DO NOTHING`, [randomUUID(), row.id, row.organization_id, row.invited_by, personId, body.reason]);
      const declined = row.status === 'pending' && row.expires_at.getTime() > Date.now();
      if (declined) await this.answer(db, row, personId, false);
      await lockSelfServicePerson(db, personId, actor);
      return { contract: invitationReportContract, invitationId: row.id, reported: true as const, declined, changed: saved.rowCount === 1 };
    });
  }
}
