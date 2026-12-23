import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { AuthenticatedSubject } from './auth.js';
import { invitationEmail } from './email-invitations.js';
import { currentOperatorAuthentication, lockOperatorClientAuthentication } from './operator-authentication.js';
import { currentOperatorRole } from './operator-role-status.js';
import { OperatorError, OperatorStore, validOperatorReference } from './operators.js';
import { OrganizationError, validId, type OrganizationStore } from './organizations.js';

/**
 * SCIM-001: a company's own staff directory adds and removes its people in the
 * company's AccessLobby organization.
 *
 * Off unless the deployment sets STAFF_IMPORT_ENABLED and an AccessLobby
 * operator turned it on for that one organization, with the company's own email
 * domains. The directory never creates an account and never signs anyone in: it
 * causes an email invitation (INV-001), which the person accepts with their own
 * AccessLobby account. Stopping a person ends their membership at once.
 */
export const staffImportContract = 'accesslobby.staff-import.v0.1' as const;
export const adminStaffImportContract = 'accesslobby.admin-staff-import.v0.1' as const;
export const staffImportLimits = { people: 5000, invitationsPerDay: 500, liveKeys: 2, keyDays: 365 } as const;
/** How long a stopped person's record, or every record after the import is turned off, is kept. */
export const staffRecordRetentionDays = 30;
const pageSize = 25;
const fail = (status: number, code: string): never => { throw new OrganizationError(status, code); };
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

export interface StaffImportSettings { address: string }
/** Null means switched off: every route then answers 404. Both values are needed. */
export function staffImportSettings(env: Readonly<Record<string, string | undefined>> = process.env): StaffImportSettings | null {
  if (env.STAFF_IMPORT_ENABLED !== 'true') return null;
  try {
    const url = new URL(env.API_PUBLIC_ORIGIN ?? '');
    if (url.origin !== env.API_PUBLIC_ORIGIN || (url.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(url.hostname))) return null;
    return { address: `${url.origin}/scim/v2` };
  } catch { return null; }
}

const keyPattern = /^alsi_[A-Za-z0-9_-]{43}$/;
export const staffImportKeyHash = (key: string) => createHash('sha256').update(key).digest('hex');

export type StaffState = 'waiting' | 'expired' | 'declined' | 'withdrawn' | 'member' | 'left' | 'stopped';
/** Where each person stands, from the invitation and the membership, never from the directory's word alone. */
const stateSql = `CASE WHEN NOT s.active THEN 'stopped' WHEN i.status='accepted' AND m.status='active' THEN 'member' WHEN i.status='accepted' THEN 'left'
  WHEN i.status='declined' THEN 'declined' WHEN i.status='pending' AND i.expires_at>statement_timestamp() THEN 'waiting'
  WHEN i.status='pending' THEN 'expired' ELSE 'withdrawn' END`;
const peopleSql = `staff_import_people s LEFT JOIN organization_email_invitations i ON i.id=s.invitation_id
  LEFT JOIN organization_memberships m ON m.organization_id=s.organization_id AND m.person_id=i.answered_by`;
const states: readonly StaffState[] = ['waiting', 'expired', 'declined', 'withdrawn', 'member', 'left', 'stopped'];

/** Rows whose purpose has ended. The mail worker runs this with its other clean-up. */
export async function removeOldStaffRecords(pool: Pool): Promise<number> {
  return (await pool.query(`DELETE FROM staff_import_people s USING staff_import_settings o WHERE o.organization_id=s.organization_id
    AND (s.stopped_at<clock_timestamp()-make_interval(days=>$1) OR (o.status='off' AND o.changed_at<clock_timestamp()-make_interval(days=>$1)))`,
  [staffRecordRetentionDays])).rowCount ?? 0;
}

/** Issues one invitation for a staff record. The caller holds the organization row FOR UPDATE. */
export async function inviteStaff(db: PoolClient, orgId: string, inviter: string, email: string): Promise<string> {
  // A person who can no longer invite cannot do it through a key either.
  const may = await db.query(`SELECT 1 FROM organization_memberships m JOIN persons p ON p.id=m.person_id WHERE m.organization_id=$1 AND m.person_id=$2
    AND m.status='active' AND m.role IN ('owner','administrator') AND p.status='active' FOR SHARE OF p`, [orgId, inviter]);
  if (!may.rowCount) return fail(403, 'staff_key_owner_left');
  await db.query(`UPDATE organization_email_invitations SET status='revoked',decided_at=clock_timestamp()
    WHERE organization_id=$1 AND email=$2 AND status='pending' AND expires_at<=clock_timestamp()`, [orgId, email]);
  const waiting = (await db.query<{ id: string }>(`SELECT id FROM organization_email_invitations
    WHERE organization_id=$1 AND email=$2 AND status='pending'`, [orgId, email])).rows[0];
  // Someone already invited by hand keeps that one invitation and gets no second email.
  if (waiting) return waiting.id;
  // Counted from history, so deleting and adding people again does not reset it.
  const today = (await db.query<{ count: number }>(`SELECT count(*)::int AS count FROM organization_events
    WHERE organization_id=$1 AND action='staff_import.invited' AND occurred_at>clock_timestamp()-interval '1 day'`, [orgId])).rows[0]!.count;
  if (today >= staffImportLimits.invitationsPerDay) return fail(429, 'daily_invitation_limit');
  const id = randomUUID();
  await db.query(`INSERT INTO organization_email_invitations(id,organization_id,email,role,invited_by,status,expires_at,delivery)
    SELECT $1,$2,$3,'member',$4,'pending',clock_timestamp()+interval '7 days',
      CASE WHEN EXISTS(SELECT 1 FROM mail_worker_status WHERE state<>'not_set_up') THEN 'queued' ELSE 'not_sent' END`, [id, orgId, email, inviter]);
  await staffEvent(db, orgId, inviter, 'staff_import.invited');
  return id;
}

export async function staffEvent(db: PoolClient, orgId: string, actor: string, action: string, target: string | null = null) {
  await db.query('INSERT INTO organization_events(organization_id,actor_person_id,target_person_id,action) VALUES($1,$2,$3,$4)', [orgId, actor, target, action]);
}

export function emailInDomains(email: string, domains: readonly string[]): boolean {
  return domains.includes(email.slice(email.lastIndexOf('@') + 1));
}

interface SettingsRow { status: 'on' | 'off'; domains: string[]; version: string; changed_by: string; changed_at: Date; reference: string }

/** The organization's own owners: keys, people and their state. */
export class StaffImportStore {
  constructor(private readonly organizations: OrganizationStore, private readonly settings: StaffImportSettings | null) {}

  private available(): StaffImportSettings { return this.settings ?? fail(404, 'staff_import_unavailable'); }

  private async turnedOn(db: PoolClient, orgId: string, role: string): Promise<SettingsRow> {
    if (role !== 'owner') return fail(403, 'membership_permission_denied');
    const row = (await db.query<SettingsRow>('SELECT * FROM staff_import_settings WHERE organization_id=$1', [orgId])).rows[0];
    return row?.status === 'on' ? row : fail(404, 'staff_import_unavailable');
  }

  async overview(actor: string, orgId: string, source: unknown, auth?: AuthenticatedSubject) {
    const { address } = this.available(), query = object(source) ? source : {};
    if (Object.keys(query).some(key => key !== 'after' && key !== 'state') || (query.after !== undefined && !validId(query.after)) ||
        (query.state !== undefined && !states.includes(query.state as StaffState))) return fail(400, 'invalid_organization_query');
    return this.organizations.readWorkspace(actor, orgId, true, auth, async (db, role) => {
      const settings = await this.turnedOn(db, orgId, role);
      const keys = (await db.query<{ id: string; created_by: string; created_at: Date; expires_at: Date; last_used_at: Date | null; can_invite: boolean }>(
        `SELECT k.id,k.created_by,k.created_at,k.expires_at,k.last_used_at,EXISTS(SELECT 1 FROM organization_memberships m JOIN persons p ON p.id=m.person_id
            WHERE m.organization_id=k.organization_id AND m.person_id=k.created_by AND m.status='active' AND m.role IN ('owner','administrator') AND p.status='active') AS can_invite
          FROM staff_import_keys k WHERE k.organization_id=$1 AND k.revoked_at IS NULL AND k.expires_at>statement_timestamp() ORDER BY k.created_at DESC,k.id`, [orgId])).rows;
      const counts = Object.fromEntries(states.map(state => [state, 0])) as Record<StaffState, number>;
      for (const row of (await db.query<{ state: StaffState; count: number }>(`SELECT ${stateSql} AS state,count(*)::int AS count FROM ${peopleSql}
        WHERE s.organization_id=$1 GROUP BY 1`, [orgId])).rows) counts[row.state] = row.count;
      const people = (await db.query<{ id: string; email: string; state: StaffState; person_id: string | null; updated_at: Date }>(`SELECT * FROM (
          SELECT s.id,s.email,s.created_at,s.updated_at,${stateSql} AS state,i.answered_by AS person_id FROM ${peopleSql} WHERE s.organization_id=$1
            AND ($2::uuid IS NULL OR (s.created_at,s.id)<(SELECT c.created_at,c.id FROM staff_import_people c WHERE c.id=$2 AND c.organization_id=$1))) page
        WHERE $3::text IS NULL OR state=$3 ORDER BY created_at DESC,id DESC LIMIT $4`, [orgId, query.after ?? null, query.state ?? null, pageSize + 1])).rows;
      const page = people.slice(0, pageSize);
      return { contract: staffImportContract, organizationId: orgId.toLowerCase(), address, domains: settings.domains, maxKeys: staffImportLimits.liveKeys, counts,
        keys: keys.map(row => ({ id: row.id, createdBy: row.created_by, createdAt: row.created_at.toISOString(), expiresAt: row.expires_at.toISOString(),
          lastUsedAt: row.last_used_at?.toISOString() ?? null, canInvite: row.can_invite })),
        people: page.map(row => ({ id: row.id, email: row.email, state: row.state, updatedAt: row.updated_at.toISOString(),
          // As for any email invitation, a refusal never names the account behind it.
          memberPersonId: row.state === 'member' || row.state === 'left' ? row.person_id : null })),
        nextCursor: people.length > pageSize ? page.at(-1)!.id : null };
    });
  }

  /** The key is in this one answer and nowhere else. */
  async createKey(actor: string, orgId: string, input: unknown, auth?: AuthenticatedSubject) {
    this.available();
    if (input !== undefined && input !== null && (!object(input) || Object.keys(input).length)) return fail(400, 'invalid_staff_key');
    return this.organizations.manageWorkspace(actor, orgId, auth, async (db, role, event) => {
      await this.turnedOn(db, orgId, role);
      const live = await db.query('SELECT 1 FROM staff_import_keys WHERE organization_id=$1 AND revoked_at IS NULL AND expires_at>clock_timestamp()', [orgId]);
      if (live.rowCount! >= staffImportLimits.liveKeys) return fail(409, 'staff_key_limit');
      const id = randomUUID(), key = `alsi_${randomBytes(32).toString('base64url')}`;
      const row = (await db.query<{ expires_at: Date }>(`INSERT INTO staff_import_keys(id,organization_id,key_hash,created_by,expires_at)
        VALUES($1,$2,$3,$4,clock_timestamp()+make_interval(days=>$5)) RETURNING expires_at`,
      [id, orgId, staffImportKeyHash(key), actor, staffImportLimits.keyDays])).rows[0]!;
      await event('staff_import.key_created');
      return { contract: staffImportContract, organizationId: orgId.toLowerCase(), id, key, expiresAt: row.expires_at.toISOString() };
    });
  }

  async endKey(actor: string, orgId: string, keyId: string, auth?: AuthenticatedSubject) {
    this.available();
    if (!validId(keyId)) return fail(404, 'staff_key_not_found');
    return this.organizations.manageWorkspace(actor, orgId, auth, async (db, role, event) => {
      await this.turnedOn(db, orgId, role);
      const ended = await db.query(`UPDATE staff_import_keys SET revoked_at=clock_timestamp(),revoked_by=$3
        WHERE id=$1 AND organization_id=$2 AND revoked_at IS NULL`, [keyId, orgId, actor]);
      if (!ended.rowCount) return fail(404, 'staff_key_not_found');
      await event('staff_import.key_ended');
      return { contract: staffImportContract, organizationId: orgId.toLowerCase(), id: keyId.toLowerCase(), ended: true as const };
    });
  }

  /** For someone whose invitation ended without an answer, was declined, or who left and is still in the company's directory. */
  async inviteAgain(actor: string, orgId: string, staffId: string, auth?: AuthenticatedSubject) {
    this.available();
    if (!validId(staffId)) return fail(404, 'staff_person_not_found');
    return this.organizations.manageWorkspace(actor, orgId, auth, async (db, role) => {
      const settings = await this.turnedOn(db, orgId, role);
      const row = (await db.query<{ email: string; state: StaffState }>(`SELECT s.email,${stateSql} AS state FROM ${peopleSql}
        WHERE s.id=$1 AND s.organization_id=$2 FOR UPDATE OF s`, [staffId, orgId])).rows[0];
      if (!row) return fail(404, 'staff_person_not_found');
      if (['stopped', 'member', 'waiting'].includes(row.state)) return fail(409, 'staff_person_changed');
      if (!emailInDomains(row.email, settings.domains)) return fail(409, 'staff_email_not_allowed');
      const invitationId = await inviteStaff(db, orgId, actor, row.email);
      await db.query('UPDATE staff_import_people SET invitation_id=$2,updated_at=clock_timestamp() WHERE id=$1', [staffId, invitationId]);
      return { contract: staffImportContract, organizationId: orgId.toLowerCase(), id: staffId.toLowerCase(), invited: true as const };
    });
  }
}

export function parseStaffDomains(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length < 1 || value.length > 20) return null;
  const domains = value.map(item => typeof item === 'string' ? item.trim().toLowerCase() : '');
  return domains.every(domain => invitationEmail(`a@${domain}`) === `a@${domain}`) && new Set(domains).size === domains.length ? domains.sort() : null;
}

/** AccessLobby's operators: the switch for one organization. Every operator may read it; an identity operator changes it. */
export class AdminStaffImportStore {
  constructor(private readonly pool: Pool, private readonly operators: OperatorStore, private readonly settings: StaffImportSettings | null) {}

  private view(orgId: string, row: SettingsRow | undefined, extra: { canManage: boolean; liveKeys: number; people: number }) {
    return { contract: adminStaffImportContract, organizationId: orgId.toLowerCase(), available: this.settings !== null,
      status: row?.status ?? 'off' as const, domains: row?.domains ?? [], version: row?.version ?? '0',
      changedAt: row?.changed_at.toISOString() ?? null, changedBy: row?.changed_by ?? null, reference: row?.reference ?? null, ...extra };
  }

  async detail(actor: string, orgId: string, auth?: AuthenticatedSubject) {
    await this.operators.require(actor, 'read');
    if (!validId(orgId)) throw new OperatorError(404, 'organization_not_found');
    return this.operators.read(actor, async db => {
      if (!(await db.query('SELECT 1 FROM organizations WHERE id=$1', [orgId])).rowCount) throw new OperatorError(404, 'organization_not_found');
      const row = (await db.query<SettingsRow>('SELECT * FROM staff_import_settings WHERE organization_id=$1', [orgId])).rows[0];
      const facts = (await db.query<{ manage: boolean; keys: number; people: number }>(`SELECT
        EXISTS(SELECT 1 FROM platform_operator_roles WHERE person_id=$2 AND role='identity_operator' AND ${currentOperatorRole()}) AS manage,
        (SELECT count(*)::int FROM staff_import_keys WHERE organization_id=$1 AND revoked_at IS NULL AND expires_at>statement_timestamp()) AS keys,
        (SELECT count(*)::int FROM staff_import_people WHERE organization_id=$1) AS people`, [orgId, actor])).rows[0]!;
      return this.view(orgId, row, { canManage: facts.manage, liveKeys: facts.keys, people: facts.people });
    }, auth);
  }

  /** Body `{ "status": "on", "domains": ["example.com"], "expectedVersion": "0", "reference": "<ticket>" }`; `domains` only when on.
   * Turning it off ends every key at once. Members stay members. */
  async change(actor: string, orgId: string, input: unknown, auth?: AuthenticatedSubject) {
    const bad = (code: string, status = 400): never => { throw new OperatorError(status, code); };
    await this.operators.require(actor, 'people');
    if (!validId(orgId)) return bad('organization_not_found', 404);
    if (!object(input) || (input.status !== 'on' && input.status !== 'off') || !validOperatorReference(input.reference) ||
        typeof input.expectedVersion !== 'string' || !/^(0|[1-9][0-9]{0,17})$/.test(input.expectedVersion) ||
        Object.keys(input).length !== (input.status === 'on' ? 4 : 3)) return bad('invalid_staff_import_change');
    const on = input.status === 'on', domains = on ? parseStaffDomains(input.domains) : [];
    if (!domains) return bad('invalid_staff_domains');
    // Turning off must work even after the deployment switch is off.
    if (on && !this.settings) return bad('staff_import_unavailable', 409);
    const db = await this.pool.connect();
    try {
      await db.query('BEGIN');
      await db.query("SET LOCAL statement_timeout='5000ms'");
      await lockOperatorClientAuthentication(db, auth);
      // Organization first, then people: the order every organization writer uses.
      const organization = (await db.query<{ status: string }>('SELECT status FROM organizations WHERE id=$1 FOR UPDATE', [orgId])).rows[0];
      const person = (await db.query<{ status: string }>('SELECT status FROM persons WHERE id=$1 FOR SHARE', [actor])).rows[0];
      const grant = await db.query(`SELECT 1 FROM platform_operator_roles WHERE person_id=$1 AND role='identity_operator' AND ${currentOperatorRole()} FOR SHARE`, [actor]);
      if (person?.status !== 'active' || !grant.rowCount) return bad('operator_access_denied', 403);
      await currentOperatorAuthentication(db, actor, auth);
      if (!organization) return bad('organization_not_found', 404);
      if (on && organization.status !== 'active') return bad('organization_not_active', 409);
      const current = (await db.query<SettingsRow>('SELECT * FROM staff_import_settings WHERE organization_id=$1', [orgId])).rows[0];
      if ((current?.version ?? '0') !== input.expectedVersion) return bad('stale_staff_import_change', 409);
      if (!on && current?.status !== 'on') return bad('stale_staff_import_change', 409);
      const saved = (await db.query<SettingsRow>(`INSERT INTO staff_import_settings(organization_id,status,domains,changed_by,reference) VALUES($1,$2,$3,$4,$5)
        ON CONFLICT(organization_id) DO UPDATE SET status=EXCLUDED.status,domains=EXCLUDED.domains,changed_by=EXCLUDED.changed_by,
          reference=EXCLUDED.reference,version=staff_import_settings.version+1,changed_at=clock_timestamp() RETURNING *`,
      [orgId, input.status, on ? domains : current!.domains, actor, input.reference])).rows[0]!;
      if (!on) await db.query('UPDATE staff_import_keys SET revoked_at=clock_timestamp(),revoked_by=$2 WHERE organization_id=$1 AND revoked_at IS NULL', [orgId, actor]);
      await db.query(`INSERT INTO operator_audit_events(actor_person_id,action,target_type,target_id,reference) VALUES($1,$2,'organization',$3,$4)`,
        [actor, on ? 'operator.staff_import.enabled' : 'operator.staff_import.disabled', orgId, input.reference]);
      const facts = (await db.query<{ keys: number; people: number }>(`SELECT
        (SELECT count(*)::int FROM staff_import_keys WHERE organization_id=$1 AND revoked_at IS NULL AND expires_at>statement_timestamp()) AS keys,
        (SELECT count(*)::int FROM staff_import_people WHERE organization_id=$1) AS people`, [orgId])).rows[0]!;
      await currentOperatorAuthentication(db, actor, auth);
      await db.query('COMMIT');
      return this.view(orgId, saved, { canManage: true, liveKeys: facts.keys, people: facts.people });
    } catch (error) { await db.query('ROLLBACK').catch(() => {}); throw error; }
    finally { db.release(); }
  }
}

export const validStaffKey = (value: unknown): value is string => typeof value === 'string' && keyPattern.test(value);
