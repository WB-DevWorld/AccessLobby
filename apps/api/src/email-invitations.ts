import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { AuthenticatedSubject } from './auth.js';
import { acrossOrganizations } from './company-scope.js';
import { parseInviterName } from './inviter-name.js';
import { OrganizationError, validId, type OrganizationStore } from './organizations.js';

/**
 * INV-001: inviting people to an organization by email address.
 *
 * AccessLobby's identity database knows no one's email address, so nothing here
 * can tell the inviter whether an address already has an account. The answer is
 * the same either way. Only a signed-in person whose current sign-in carries
 * the address as verified can open or answer the invitation (invitation-links.ts).
 */
export const emailInvitationsContract = 'accesslobby.organization-email-invitations.v0.1' as const;
export const emailInvitationBatchContract = 'accesslobby.organization-email-invitation-batch.v0.1' as const;
export const emailInvitationLimits = {
  /** Unanswered and unexpired, per organization. */
  pendingPerOrganization: 100,
  createdPerOrganizationPerDay: 50,
  createdPerInviterPerDay: 50,
} as const;
const pageSize = 25;
/** SCIM-001: invitations a staff import caused have their own limit and do not use up this one. */
const byHand = 'NOT EXISTS (SELECT 1 FROM staff_import_people f WHERE f.invitation_id=organization_email_invitations.id)';
const fail = (status: number, code: string): never => { throw new OrganizationError(status, code); };
type Role = 'administrator' | 'member';
type State = 'pending' | 'expired' | 'accepted' | 'declined' | 'revoked';

/** Trimmed, lower-case plain address, or null. Quoted local parts, display
 * names, lists and control characters are refused, so a value is one recipient. */
export function invitationEmail(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 320) return null;
  const email = value.trim().toLowerCase();
  const match = /^([a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*)@((?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9])$/.exec(email);
  return match && match[1]!.length <= 64 && email.length <= 254 ? email : null;
}

export function parseEmailInvitationBody(value: unknown): { email: string; role: Role; inviterName: string | null } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return fail(400, 'invalid_email_invitation');
  const body = value as Record<string, unknown>, email = invitationEmail(body.email);
  if (Object.keys(body).some(key => !['email', 'role', 'inviterName'].includes(key)) || !email ||
      (body.role !== 'administrator' && body.role !== 'member')) return fail(400, 'invalid_email_invitation');
  return { email, role: body.role, inviterName: parseInviterName(body.inviterName) };
}

/** Up to one day's allowance in one request. A repeated address counts once. */
export function parseEmailInvitationListBody(value: unknown): { emails: string[]; role: Role; inviterName: string | null } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return fail(400, 'invalid_email_invitation_list');
  const body = value as Record<string, unknown>;
  if (Object.keys(body).some(key => !['emails', 'role', 'inviterName'].includes(key)) || !Array.isArray(body.emails) || !body.emails.length ||
      body.emails.length > emailInvitationLimits.createdPerInviterPerDay || (body.role !== 'administrator' && body.role !== 'member')) {
    return fail(400, 'invalid_email_invitation_list');
  }
  const emails = body.emails.map(invitationEmail);
  if (emails.includes(null)) return fail(400, 'invalid_email_invitation_list');
  return { emails: [...new Set(emails as string[])], role: body.role, inviterName: parseInviterName(body.inviterName) };
}

export function parseEmailInvitationQuery(value: unknown): { after?: string; status?: State } {
  const query: { after?: string; status?: State } = {};
  for (const [key, source] of Object.entries(value ?? {})) {
    if (key === 'after' && validId(source)) query.after = source.toLowerCase();
    else if (key === 'status' && ['pending', 'expired', 'accepted', 'declined', 'revoked'].includes(source as string)) query.status = source as State;
    else return fail(400, 'invalid_organization_query');
  }
  return query;
}

interface Row {
  id: string; email: string | null; role: Role; status: Exclude<State, 'expired'>; created_at: Date; expires_at: Date;
  decided_at: Date | null; answered_by: string | null; delivery: 'queued' | 'sent' | 'failed' | 'not_sent'; expired: boolean;
}

export class EmailInvitationStore {
  constructor(private readonly organizations: OrganizationStore) {}

  async create(actor: string, orgId: string, input: unknown, auth?: AuthenticatedSubject) {
    const { email, role, inviterName } = parseEmailInvitationBody(input);
    if (auth?.verifiedEmail === email) return fail(400, 'cannot_invite_self');
    return this.organizations.manageWorkspace(actor, orgId, auth, async (db, actorRole, event) => {
      const waiting = await this.prepare(db, actor, orgId, [email], role, actorRole);
      if (waiting.size) return fail(409, 'email_invitation_pending');
      await this.requireRoom(db, actor, orgId, 1);
      const row = await this.insert(db, actor, orgId, email, role, inviterName);
      await event('invitation.created');
      return { id: row.id, organizationId: orgId.toLowerCase(), email, role, expiresAt: row.expires_at.toISOString(), delivery: row.delivery };
    }, { whenFrozen: true });
  }

  /** INV-003. Body `{ "emails": [..], "role", "inviterName"? }`. All or nothing for
   * a wrong address or a limit. Addresses that already have an invitation
   * waiting, and the inviter's own, are left out and counted. */
  async createMany(actor: string, orgId: string, input: unknown, auth?: AuthenticatedSubject) {
    const { emails: asked, role, inviterName } = parseEmailInvitationListBody(input);
    const emails = asked.filter(email => email !== auth?.verifiedEmail);
    return this.organizations.manageWorkspace(actor, orgId, auth, async (db, actorRole, event) => {
      const waiting = await this.prepare(db, actor, orgId, emails, role, actorRole);
      const fresh = emails.filter(email => !waiting.has(email));
      if (fresh.length) await this.requireRoom(db, actor, orgId, fresh.length);
      for (const email of fresh) { await this.insert(db, actor, orgId, email, role, inviterName); await event('invitation.created'); }
      return { contract: emailInvitationBatchContract, organizationId: orgId.toLowerCase(), role, created: fresh.length,
        alreadyWaiting: waiting.size, leftOutYourself: asked.length !== emails.length };
    });
  }

  /** Serializes one inviter across organizations, ends expired invitations to
   * these addresses, and returns the addresses still waiting for an answer. */
  private async prepare(db: PoolClient, actor: string, orgId: string, emails: string[], role: Role, actorRole: 'owner' | 'administrator') {
    if (role === 'administrator' && actorRole !== 'owner') return fail(403, 'membership_permission_denied');
    // The organization row is already locked.
    await db.query("SELECT pg_advisory_xact_lock(hashtextextended('accesslobby.email-invitation:' || $1::text, 0))", [actor.toLowerCase()]);
    await db.query(`UPDATE organization_email_invitations SET status='revoked',decided_at=clock_timestamp()
      WHERE organization_id=$1 AND email=ANY($2::text[]) AND status='pending' AND expires_at<=clock_timestamp()`, [orgId, emails]);
    return new Set((await db.query<{ email: string }>(`SELECT email FROM organization_email_invitations
      WHERE organization_id=$1 AND email=ANY($2::text[]) AND status='pending'`, [orgId, emails])).rows.map(row => row.email));
  }

  private async requireRoom(db: PoolClient, actor: string, orgId: string, wanted: number) {
    // One person's own daily limit counts what they sent from every organization.
    const counts = (await acrossOrganizations(db, orgId, () => db.query<{ pending: number; organization_day: number; inviter_day: number }>(`SELECT
      (SELECT count(*)::int FROM organization_email_invitations WHERE organization_id=$1 AND status='pending' AND expires_at>clock_timestamp() AND ${byHand}) AS pending,
      (SELECT count(*)::int FROM organization_email_invitations WHERE organization_id=$1 AND created_at>clock_timestamp()-interval '1 day' AND ${byHand}) AS organization_day,
      (SELECT count(*)::int FROM organization_email_invitations WHERE invited_by=$2 AND created_at>clock_timestamp()-interval '1 day' AND ${byHand}) AS inviter_day`,
    [orgId, actor]))).rows[0]!;
    if (counts.pending + wanted > emailInvitationLimits.pendingPerOrganization) return fail(429, 'pending_invitation_limit');
    if (counts.organization_day + wanted > emailInvitationLimits.createdPerOrganizationPerDay ||
        counts.inviter_day + wanted > emailInvitationLimits.createdPerInviterPerDay) return fail(429, 'daily_invitation_limit');
  }

  private async insert(db: PoolClient, actor: string, orgId: string, email: string, role: Role, inviterName: string | null) {
    // Without a mail account nothing is queued, so an old invitation is never
    // sent by surprise on the day email is switched on.
    return (await db.query<{ id: string; delivery: string; expires_at: Date }>(`INSERT INTO organization_email_invitations
      (id,organization_id,email,role,invited_by,status,expires_at,inviter_name,delivery)
      SELECT $1,$2,$3,$4,$5,'pending',clock_timestamp()+interval '7 days',$6,
        CASE WHEN EXISTS(SELECT 1 FROM mail_worker_status WHERE state<>'not_set_up') THEN 'queued' ELSE 'not_sent' END
      RETURNING id,delivery,expires_at`, [randomUUID(), orgId, email, role, actor, inviterName])).rows[0]!;
  }

  async revoke(actor: string, orgId: string, invitationId: string, auth?: AuthenticatedSubject) {
    return this.organizations.manageWorkspace(actor, orgId, auth, async (db, actorRole, event) => {
      const row = (await db.query<{ role: Role }>(`SELECT role FROM organization_email_invitations
        WHERE id=$1 AND organization_id=$2 AND status='pending' FOR UPDATE`, [invitationId, orgId])).rows[0];
      if (!row) return fail(404, 'invitation_not_found');
      if (actorRole !== 'owner' && row.role === 'administrator') return fail(403, 'membership_permission_denied');
      await db.query("UPDATE organization_email_invitations SET status='revoked',decided_at=clock_timestamp() WHERE id=$1", [invitationId]);
      await event('invitation.revoked');
      return { revoked: true };
    }, { whenFrozen: true });
  }

  /** Newest first. The page says whether email is switched on, never why or where. */
  async list(personId: string, orgId: string, source: unknown, auth?: AuthenticatedSubject) {
    const query = parseEmailInvitationQuery(source);
    return this.organizations.readWorkspace(personId, orgId, true, auth, async (db, viewerRole) => {
      const result = await db.query<Row>(`SELECT * FROM (SELECT i.id,i.email,i.role,i.status,i.created_at,i.expires_at,i.decided_at,
          i.answered_by,i.delivery,(i.status='pending' AND i.expires_at<=statement_timestamp()) AS expired
        FROM organization_email_invitations i WHERE i.organization_id=$1
          AND ($2::uuid IS NULL OR (i.created_at,i.id)<(SELECT c.created_at,c.id FROM organization_email_invitations c
            WHERE c.id=$2::uuid AND c.organization_id=$1))) page
        WHERE $3::text IS NULL OR CASE WHEN expired THEN 'expired' ELSE status END=$3
        ORDER BY created_at DESC,id DESC LIMIT $4`, [orgId, query.after ?? null, query.status ?? null, pageSize + 1]);
      const mail = await db.query("SELECT 1 FROM mail_worker_status WHERE state<>'not_set_up'");
      const rows = result.rows.slice(0, pageSize);
      return { contract: emailInvitationsContract, organizationId: orgId.toLowerCase(), viewerRole,
        emailDelivery: mail.rowCount ? 'on' as const : 'off' as const,
        invitations: rows.map(row => ({ id: row.id, email: row.email, role: row.role, status: row.expired ? 'expired' as const : row.status,
          createdAt: row.created_at.toISOString(), expiresAt: row.expires_at.toISOString(), decidedAt: row.decided_at?.toISOString() ?? null,
          delivery: row.delivery,
          // Accepting makes the person a visible member; a refusal never names the account behind it.
          memberPersonId: row.status === 'accepted' ? row.answered_by : null,
          canRevoke: row.status === 'pending' && !row.expired && (viewerRole === 'owner' || row.role === 'member') })),
        nextCursor: result.rows.length > pageSize ? rows.at(-1)!.id : null };
    }, { whenFrozen: true });
  }
}
