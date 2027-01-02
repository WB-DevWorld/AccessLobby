import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { AuthenticatedSubject } from './auth.js';
import { AccountSessionsStore } from './account-sessions.js';
import { higherRole, movePersonalItems, moveMembership, undoMoves, type MoveRow } from './account-merge-moves.js';
import { currentOperatorRole } from './operator-role-status.js';
import { OperatorError } from './operators.js';
import { lockRequestAuthentication, RequestAuthenticationError } from './request-authentication.js';
import { validId, type OrganizationRole, type OrganizationStore } from './organizations.js';

export const accountMergeContract = 'accesslobby.account-merge.v0.1' as const;
export const organizationMergesContract = 'accesslobby.organization-account-merges.v0.1' as const;

/** MRG-001. The whole policy in one place, as the owner approved it on 28 December 2026. */
export const mergePolicy = Object.freeze({
  /** Days in which either account, or an owner of one of its organizations, can stop it. */
  objectDays: 7,
  /** Days after the merge in which it can be undone. */
  undoDays: 30,
  /** Both sign-ins and the choices happen in one sitting. */
  sittingMinutes: 30,
  /** Each account proves itself with a sign-in this recent, which includes its second step. */
  recentSignInSeconds: 600,
});

const fail = (status: number, code: string): never => { throw new OperatorError(status, code); };
const only = (value: unknown, keys: readonly string[]): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const codeHash = (code: string) => createHash('sha256').update(`accesslobby.account-merge.v1:${code}`).digest('hex');
const seconds = () => Math.floor(Date.now() / 1000);
/** Enough for its owner to recognize, too little for anybody else to use. */
export function maskedEmail(email: string | null): string | null {
  const [name, domain] = email?.split('@') ?? [];
  return name && domain ? `${name.slice(0, name.length > 2 ? 2 : 1)}…@${domain}` : null;
}

type Status = 'proving' | 'joined' | 'waiting' | 'merged' | 'finished' | 'stopped' | 'undone';
export type StopReason = 'account_stopped' | 'owner_stopped' | 'proof_expired' | 'replaced' | 'warning_failed' | 'account_changed' | 'not_allowed' | 'restored';
interface MergeRow { id: string; first_person_id: string; second_person_id: string | null; closing_person_id: string | null; status: Status;
  first_email: string | null; second_email: string | null; created_at: Date; proof_ends_at: Date; confirmed_at: Date | null; confirmed_by: string | null;
  wait_ends_at: Date | null; merged_at: Date | null; undo_until: Date | null; closed_status_version: string | null; ended_at: Date | null; end_reason: StopReason | null }
const columns = ['id', 'first_person_id', 'second_person_id', 'closing_person_id', 'status', 'first_email', 'second_email', 'created_at', 'proof_ends_at', 'confirmed_at',
  'confirmed_by', 'wait_ends_at', 'merged_at', 'undo_until', 'closed_status_version', 'ended_at', 'end_reason'].map(name => `g.${name}`).join(',');
const other = (row: MergeRow, personId: string) => row.first_person_id === personId ? row.second_person_id : row.first_person_id;
const keptOf = (row: MergeRow) => other(row, row.closing_person_id!)!;
const proofOver = (row: MergeRow) => (row.status === 'proving' || row.status === 'joined') && row.proof_ends_at.getTime() <= Date.now();

async function transaction<T>(pool: Pool, work: (db: PoolClient) => Promise<T>): Promise<T> {
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    await db.query("SET LOCAL statement_timeout = '10000ms'");
    const result = await work(db);
    await db.query('COMMIT');
    return result;
  } catch (error) { await db.query('ROLLBACK').catch(() => {}); throw error; }
  finally { db.release(); }
}

/** The open merge an account is part of, if any. People are always locked before it. */
export async function openMerge(db: PoolClient | Pool, personId: string, lock = ''): Promise<MergeRow | undefined> {
  return (await db.query<MergeRow>(`SELECT ${columns} FROM account_merges g WHERE g.ended_at IS NULL AND (g.first_person_id=$1 OR g.second_person_id=$1) ${lock}`, [personId])).rows[0];
}

/** For writers elsewhere that must wait: true until the merge ended or its undo days are over. A sitting whose time ran out does not count. */
export async function mergeUnderWay(db: PoolClient, personId: string): Promise<boolean> {
  const row = await openMerge(db, personId);
  return !!row && !proofOver(row);
}

/** Why an account cannot take part now. The website explains each one. */
export type MergeBlocker = 'account_suspended' | 'operator_account' | 'recovery_open' | 'deletion_open' | 'staff_import' | 'owner_request_open';
export async function mergeBlockers(db: PoolClient, personId: string, email: string | null): Promise<MergeBlocker[]> {
  const row = (await db.query<Record<MergeBlocker, boolean>>(`SELECT p.status<>'active' AS account_suspended,
      EXISTS(SELECT 1 FROM platform_operator_roles o WHERE o.person_id=p.id AND ${currentOperatorRole('o')}) AS operator_account,
      EXISTS(SELECT 1 FROM account_recovery_requests r WHERE r.person_id=p.id AND r.closed_at IS NULL AND r.expires_at>clock_timestamp()) AS recovery_open,
      EXISTS(SELECT 1 FROM account_deletion_requests d WHERE d.person_id=p.id AND d.status='requested') AS deletion_open,
      EXISTS(SELECT 1 FROM staff_import_people s JOIN organization_memberships m ON m.organization_id=s.organization_id AND m.person_id=p.id AND m.status='active'
        LEFT JOIN organization_email_invitations i ON i.id=s.invitation_id WHERE s.active AND (i.answered_by=p.id OR s.email=lower($2::text))) AS staff_import,
      EXISTS(SELECT 1 FROM organization_owner_requests q WHERE (q.asked_by=p.id OR q.earlier_owners @> ARRAY[p.id])
        AND (q.closed_at IS NULL AND q.expires_at>clock_timestamp() OR q.status='completed' AND q.undo_until>clock_timestamp())) AS owner_request_open
    FROM persons p WHERE p.id=$1`, [personId, email])).rows[0];
  if (!row) return ['account_suspended'];
  return (Object.keys(row) as MergeBlocker[]).filter(name => row[name]);
}

const appsOf = async (db: PoolClient, personId: string) => (await db.query<{ client_id: string; name: string | null; used_at: Date }>(`SELECT u.client_id,a.name,u.used_at FROM (
    SELECT client_id,max(used_at) AS used_at FROM (SELECT client_id,last_signed_in_at AS used_at FROM person_application_connections WHERE person_id=$1
      UNION ALL SELECT x.client_id,m.first_entered_at FROM application_members m JOIN applications x ON x.id=m.application_id WHERE m.person_id=$1) every_use GROUP BY client_id) u
  LEFT JOIN applications a ON a.client_id=u.client_id WHERE u.client_id<>'accesslobby-web' ORDER BY lower(a.name),u.client_id`, [personId])).rows;

/** What closing this account would mean: what moves, and what stays behind. */
async function overview(db: PoolClient, mergeId: string, closing: string, kept: string) {
  const apps = await appsOf(db, closing);
  const organizations = (await db.query<{ id: string; name: string; role: OrganizationRole; kept_role: OrganizationRole | null; other_owner: boolean; agreed: OrganizationRole | null }>(
    `SELECT o.id,o.name,m.role,k.role AS kept_role,r.role AS agreed,EXISTS(SELECT 1 FROM organization_memberships w JOIN persons p ON p.id=w.person_id AND p.status='active'
        WHERE w.organization_id=o.id AND w.role='owner' AND w.status='active' AND w.person_id<>ALL(ARRAY[$1,$2]::uuid[])) AS other_owner
      FROM organization_memberships m JOIN organizations o ON o.id=m.organization_id
        LEFT JOIN organization_memberships k ON k.organization_id=o.id AND k.person_id=$2 AND k.status='active'
        LEFT JOIN account_merge_roles r ON r.organization_id=o.id AND r.merge_id=$3
      WHERE m.person_id=$1 AND m.status='active' ORDER BY lower(o.name),o.id`, [closing, kept, mergeId])).rows;
  const owned = (await db.query<{ id: string; name: string }>(`SELECT id,name FROM applications WHERE owner_person_id=$1 AND owner_organization_id IS NULL AND status<>'cancelled'
    ORDER BY lower(name),id`, [closing])).rows;
  const machines = (await db.query<{ id: string; name: string }>(runningMachines, [closing])).rows;
  return { apps: apps.map(app => ({ clientId: app.client_id, name: app.name, lastUsedAt: app.used_at.toISOString() })),
    organizations: organizations.map(item => {
      const higher = item.kept_role !== null && higherRole(item.role, item.kept_role), alone = item.role === 'owner' && !item.other_owner;
      return { id: item.id, name: item.name, role: item.role, keptRole: item.kept_role,
        // Who decides about a higher role: nobody needs to, an owner agreed, or an owner still has to.
        higherRole: !higher ? null : alone ? 'moves' as const : item.agreed && !higherRole(item.role, item.agreed) ? 'agreed' as const : 'needs_owner' as const };
    }), ownedApps: owned, runningServices: machines };
}
/** ORG-003: the owners of a suspended organization cannot object, so nothing moves there. The person can leave it. */
const suspendedOrganizations = `SELECT 1 FROM organization_memberships m JOIN organizations o ON o.id=m.organization_id WHERE m.person_id=$1 AND m.status='active' AND o.status<>'active' LIMIT 1`;
/** A personal service or AI agent can never change hands, so it must be stopped first. */
const runningMachines = `SELECT id,name FROM machine_identities WHERE owner_person_id=$1 AND status IN ('requested','approved') AND expires_at>clock_timestamp() ORDER BY lower(name),id`;

/** Tells both accounts. The address travels with the email, so the merge can forget it. */
async function tell(db: PoolClient, row: MergeRow, kind: 'waiting' | 'merged' | 'stopped' | 'undone') {
  for (const [personId, email] of [[row.first_person_id, row.first_email], [row.second_person_id, row.second_email]]) {
    if (personId && email) await db.query('INSERT INTO account_merge_mails(id,merge_id,person_id,kind,email) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING', [randomUUID(), row.id, personId, kind, email]);
  }
}
export async function stopMerge(db: PoolClient, row: MergeRow, reason: StopReason, by: string | null = null): Promise<void> {
  if (row.status === 'waiting') await tell(db, row, 'stopped');
  // An earlier warning that was not sent yet would now be wrong.
  await db.query("UPDATE account_merge_mails SET delivery='failed',email=NULL WHERE merge_id=$1 AND kind='waiting' AND delivery='queued'", [row.id]);
  await db.query(`UPDATE account_merges SET status='stopped',ended_at=clock_timestamp(),ended_by=$2,end_reason=$3,first_email=NULL,second_email=NULL,code_hash=NULL WHERE id=$1`, [row.id, by, reason]);
}
const mergeRow = async (db: PoolClient, id: string, lock = 'FOR UPDATE') => (await db.query<MergeRow>(`SELECT ${columns} FROM account_merges g WHERE g.id=$1 ${lock}`, [id])).rows[0];

/** After a restore (RST-002), with both people locked. False when somebody else ended it first. */
export async function stopRestoredMerge(db: PoolClient, id: string): Promise<boolean> {
  const row = await mergeRow(db, id);
  if (!row || row.ended_at || row.status === 'merged') return false;
  await stopMerge(db, row, 'restored');
  return true;
}

/** Locks in the order every writer uses: apps, organizations, memberships, people, then the merge. */
async function lockForMove(db: PoolClient, row: MergeRow) {
  const pair = [row.first_person_id, row.second_person_id];
  await db.query('SELECT id FROM applications WHERE owner_person_id=ANY($1::uuid[]) AND owner_organization_id IS NULL ORDER BY id FOR UPDATE', [pair]);
  await db.query(`SELECT id FROM organizations WHERE id IN (SELECT organization_id FROM organization_memberships WHERE person_id=ANY($1::uuid[])) ORDER BY id FOR UPDATE`, [pair]);
  await db.query('SELECT 1 FROM organization_memberships WHERE person_id=ANY($1::uuid[]) ORDER BY organization_id,person_id FOR UPDATE', [pair]);
  await db.query('SELECT id FROM persons WHERE id=ANY($1::uuid[]) ORDER BY id FOR UPDATE', [pair]);
  return (await mergeRow(db, row.id))!;
}

const setStatus = async (db: PoolClient, personId: string, status: 'active' | 'suspended', reference: string, by: string) => {
  const version = (await db.query<{ status_version: string }>(`UPDATE persons SET status=$2,status_version=status_version+1,
    session_not_before=GREATEST(session_not_before,floor(extract(epoch FROM clock_timestamp()))::bigint+1),status_change_reference=$3,status_changed_by=$4,updated_at=now()
    WHERE id=$1 RETURNING status_version`, [personId, status, reference, by])).rows[0]!.status_version;
  await db.query('DELETE FROM peer_session_receipts WHERE person_id=$1', [personId]);
  return version;
};

/** The merge itself, 7 days after both accounts were warned. Everything is checked again; a doubt stops it and changes nothing. */
async function completeMerge(db: PoolClient, id: string): Promise<'merged' | 'stopped' | 'skipped'> {
  const seen = await mergeRow(db, id, '');
  if (seen?.status !== 'waiting') return 'skipped';
  const row = await lockForMove(db, seen);
  if (row.status !== 'waiting' || row.wait_ends_at!.getTime() > Date.now()) return 'skipped';
  const closing = row.closing_person_id!, kept = keptOf(row), actor = row.confirmed_by!;
  const mails = (await db.query<{ delivery: string }>("SELECT delivery FROM account_merge_mails WHERE merge_id=$1 AND kind='waiting'", [id])).rows;
  if (mails.length !== 2 || mails.some(mail => mail.delivery === 'failed')) { await stopMerge(db, row, 'warning_failed'); return 'stopped'; }
  if (mails.some(mail => mail.delivery !== 'sent')) return 'skipped';
  const blocked = [...await mergeBlockers(db, closing, closing === row.first_person_id ? row.first_email : row.second_email),
    ...await mergeBlockers(db, kept, kept === row.first_person_id ? row.first_email : row.second_email)];
  if (blocked.length || (await db.query(runningMachines, [closing])).rowCount || (await db.query(suspendedOrganizations, [closing])).rowCount) { await stopMerge(db, row, 'not_allowed'); return 'stopped'; }
  // The person accepted app by app, and the owners had their days: neither holds for what came later.
  const accepted = new Set((await db.query<{ client_id: string }>('SELECT client_id FROM account_merge_apps WHERE merge_id=$1', [id])).rows.map(app => app.client_id));
  const memberships = (await db.query<{ organization_id: string; later: boolean }>(`SELECT m.organization_id,t.started_at>$2 AS later FROM organization_memberships m
    JOIN organization_membership_periods t ON t.organization_id=m.organization_id AND t.person_id=m.person_id AND t.ended_at IS NULL
    WHERE m.person_id=$1 AND m.status='active' ORDER BY m.organization_id`, [closing, row.confirmed_at])).rows;
  if ((await appsOf(db, closing)).some(app => !accepted.has(app.client_id)) || memberships.some(item => item.later)) { await stopMerge(db, row, 'account_changed'); return 'stopped'; }
  for (const { organization_id: organization } of memberships) {
    const agreed = (await db.query<{ role: OrganizationRole }>('SELECT role FROM account_merge_roles WHERE merge_id=$1 AND organization_id=$2', [id, organization])).rows[0]?.role;
    const role = (await db.query<{ role: OrganizationRole }>('SELECT role FROM organization_memberships WHERE organization_id=$1 AND person_id=$2', [organization, closing])).rows[0]!.role;
    await moveMembership(db, id, organization, closing, kept, actor, agreed !== undefined && !higherRole(role, agreed));
  }
  await movePersonalItems(db, id, closing, kept, actor);
  const version = await setStatus(db, closing, 'suspended', `account-merge:${id}`, actor);
  await db.query(`UPDATE account_merges SET status='merged',merged_at=clock_timestamp(),undo_until=clock_timestamp()+make_interval(days=>$2),closed_status_version=$3 WHERE id=$1`, [id, mergePolicy.undoDays, version]);
  await tell(db, row, 'merged');
  return 'merged';
}

async function undoMerge(db: PoolClient, seen: MergeRow, actor: string) {
  const row = await lockForMove(db, seen);
  if (row.status !== 'merged' || row.undo_until!.getTime() <= Date.now()) return fail(409, 'account_merge_closed');
  const closing = row.closing_person_id!, kept = keptOf(row);
  const person = (await db.query<{ status: string; status_version: string }>('SELECT status,status_version FROM persons WHERE id=$1', [closing])).rows[0]!;
  // An operator suspended the account for another reason since: that stands.
  if (person.status !== 'suspended' || person.status_version !== row.closed_status_version) return fail(409, 'account_merge_changed');
  await setStatus(db, closing, 'active', `account-merge-undone:${row.id}`, actor);
  const moves = (await db.query<MoveRow>('SELECT kind,target_id,details FROM account_merge_moves WHERE merge_id=$1 AND undone_at IS NULL ORDER BY kind,target_id', [row.id])).rows;
  const unchanged = await undoMoves(db, row.id, moves, closing, kept, actor);
  await tell(db, row, 'undone');
  await db.query(`UPDATE account_merges SET status='undone',ended_at=clock_timestamp(),ended_by=$2,first_email=NULL,second_email=NULL WHERE id=$1`, [row.id, actor]);
  return unchanged;
}

/** The two accounts' side: prove both, choose, confirm, follow, stop and undo. */
export class AccountMergeStore extends AccountSessionsStore {
  /** `enabled` is the operator's switch. Without working email nobody would see the warning, so merging stays closed then. */
  constructor(private readonly mergePool: Pool, private readonly enabled = process.env.ACCOUNT_MERGE_ENABLED === 'true') { super(mergePool); }

  private async inTransaction<T>(personId: string, actor: AuthenticatedSubject, lock: 'share' | 'update', work: (db: PoolClient) => Promise<T>) {
    const result = await transaction(this.mergePool, async db => { await this.person(db, personId, actor, lock); return work(db); });
    if (actor.expiresAt! <= seconds()) return fail(401, 'account_session_unauthorized');
    return result;
  }
  private recent(actor: AuthenticatedSubject) {
    return Number.isSafeInteger(actor.authTime) && seconds() - actor.authTime! <= mergePolicy.recentSignInSeconds;
  }
  private async available(db: PoolClient) {
    return this.enabled && (await db.query("SELECT 1 FROM mail_worker_status WHERE state IN ('ready','limited') AND seen_at>clock_timestamp()-interval '10 minutes'")).rowCount !== 0;
  }
  /** What each proof needs, for either account. */
  private async prove(db: PoolClient, personId: string, actor: AuthenticatedSubject, input: Record<string, unknown>) {
    if (!await this.available(db)) return fail(409, 'account_merge_not_available');
    if (!this.recent(actor)) return fail(403, 'recent_sign_in_required');
    // Only the sign-in service knows this. The website reads it with the person's own token and never says "false" when it is unsure.
    if (input.companySignIn !== false) return fail(409, 'company_sign_in');
    if (!actor.verifiedEmail) return fail(409, 'verified_email_required');
    const [blocker] = await mergeBlockers(db, personId, actor.verifiedEmail);
    if (blocker) return fail(409, blocker);
    return actor.verifiedEmail;
  }

  private async state(db: PoolClient, personId: string, actor: AuthenticatedSubject) {
    const row = await openMerge(db, personId) ?? (await db.query<MergeRow>(`SELECT ${columns} FROM account_merges g WHERE (g.first_person_id=$1 OR g.second_person_id=$1)
      AND g.confirmed_at IS NOT NULL ORDER BY g.created_at DESC,g.id LIMIT 1`, [personId])).rows[0];
    const base = { contract: accountMergeContract, available: await this.available(db), recentSignIn: this.recent(actor),
      policy: { objectDays: mergePolicy.objectDays, undoDays: mergePolicy.undoDays, sittingMinutes: mergePolicy.sittingMinutes } };
    if (!row || proofOver(row)) return { ...base, merge: null };
    const otherId = other(row, personId), iso = (value: Date | null) => value?.toISOString() ?? null;
    const closing = row.closing_person_id && (row.closing_person_id === personId ? 'this' as const : 'other' as const);
    const view = { id: row.id, status: row.status, closing, startedHere: row.first_person_id === personId, otherEmail: maskedEmail(row.first_person_id === personId ? row.second_email : row.first_email),
      proofEndsAt: iso(row.proof_ends_at)!, confirmedAt: iso(row.confirmed_at), waitEndsAt: iso(row.wait_ends_at), mergedAt: iso(row.merged_at), undoUntil: iso(row.undo_until),
      endedAt: iso(row.ended_at), endReason: row.end_reason };
    if (row.status === 'joined') return { ...base, merge: { ...view, closeThis: await overview(db, row.id, personId, otherId!), closeOther: await overview(db, row.id, otherId!, personId) } };
    if (row.status === 'waiting') return { ...base, merge: { ...view, moving: await overview(db, row.id, row.closing_person_id!, keptOf(row)) } };
    return { ...base, merge: view };
  }

  async status(personId: string, actor: AuthenticatedSubject) {
    return this.inTransaction(personId, actor, 'share', db => this.state(db, personId, actor));
  }

  /** One indexed lookup for the warning on the person's own pages. */
  async websiteNotes(personId: string): Promise<{ accountMergeOpen?: true }> {
    const open = (await this.mergePool.query("SELECT 1 FROM account_merges WHERE ended_at IS NULL AND status='waiting' AND (first_person_id=$1 OR second_person_id=$1)", [personId])).rowCount;
    return open ? { accountMergeOpen: true } : {};
  }

  /** Body `{ "companySignIn": false }`. The code is in this answer only; the website keeps it, sealed, until the other account has signed in. */
  async start(personId: string, actor: AuthenticatedSubject, input: unknown) {
    if (!only(input, ['companySignIn'])) return fail(400, 'invalid_account_merge');
    return this.inTransaction(personId, actor, 'update', async db => {
      const email = await this.prove(db, personId, actor, input);
      const open = await openMerge(db, personId, 'FOR UPDATE');
      if (open && open.status !== 'proving' && open.status !== 'joined') return fail(409, 'account_merge_open');
      if (open) await stopMerge(db, open, proofOver(open) ? 'proof_expired' : 'replaced');
      const code = randomBytes(32).toString('base64url');
      await db.query(`INSERT INTO account_merges(id,first_person_id,status,code_hash,first_email,proof_ends_at) VALUES($1,$2,'proving',$3,$4,clock_timestamp()+make_interval(mins=>$5))`,
        [randomUUID(), personId, codeHash(code), email, mergePolicy.sittingMinutes]);
      return { ...await this.state(db, personId, actor), code };
    });
  }

  /** Body `{ "code", "companySignIn": false }`, from the second account in the same browser. */
  async join(personId: string, actor: AuthenticatedSubject, input: unknown) {
    if (!only(input, ['code', 'companySignIn']) || typeof input.code !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(input.code)) return fail(400, 'invalid_account_merge');
    const hash = codeHash(input.code);
    return this.inTransaction(personId, actor, 'update', async db => {
      const row = (await db.query<MergeRow>(`SELECT ${columns} FROM account_merges g WHERE g.code_hash=$1 AND g.status='proving' FOR UPDATE`, [hash])).rows[0];
      if (!row || proofOver(row)) return fail(409, 'account_merge_proof_expired');
      if (row.first_person_id === personId) return fail(409, 'same_account');
      const email = await this.prove(db, personId, actor, input);
      const own = (await db.query<MergeRow>(`SELECT ${columns} FROM account_merges g WHERE g.ended_at IS NULL AND g.id<>$2 AND (g.first_person_id=$1 OR g.second_person_id=$1) FOR UPDATE`, [personId, row.id])).rows[0];
      if (own && own.status !== 'proving' && own.status !== 'joined') return fail(409, 'account_merge_open');
      if (own) await stopMerge(db, own, proofOver(own) ? 'proof_expired' : 'replaced');
      await db.query("UPDATE account_merges SET status='joined',second_person_id=$2,second_email=$3,code_hash=NULL WHERE id=$1", [row.id, personId, email]);
      return this.state(db, personId, actor);
    });
  }

  /** Body `{ "mergeId", "close": "this" | "other", "acceptedApps": [client IDs] }`. Every app the closing account used must be named. */
  async confirm(personId: string, actor: AuthenticatedSubject, input: unknown) {
    if (!only(input, ['mergeId', 'close', 'acceptedApps']) || !validId(input.mergeId) || (input.close !== 'this' && input.close !== 'other') || !Array.isArray(input.acceptedApps) ||
        input.acceptedApps.length > 1000 || !input.acceptedApps.every(id => typeof id === 'string' && /^[a-z0-9_-]{1,80}$/.test(id))) return fail(400, 'invalid_account_merge');
    if (!this.recent(actor)) return fail(403, 'recent_sign_in_required');
    const accepted = new Set(input.acceptedApps as string[]);
    return this.inTransaction(personId, actor, 'share', async db => {
      if (!await this.available(db)) return fail(409, 'account_merge_not_available');
      const row = await this.own(db, personId, input.mergeId as string);
      const closing = input.close === 'this' ? personId : other(row, personId);
      if (row.status === 'waiting' && row.closing_person_id === closing) return this.state(db, personId, actor);
      if (row.status !== 'joined' || proofOver(row)) return fail(409, 'account_merge_proof_expired');
      for (const [id, email] of [[row.first_person_id, row.first_email], [row.second_person_id!, row.second_email]] as const) {
        const [blocker] = await mergeBlockers(db, id, email);
        if (blocker) return fail(409, blocker);
      }
      if ((await db.query(runningMachines, [closing])).rowCount) return fail(409, 'service_running');
      if ((await db.query(suspendedOrganizations, [closing])).rowCount) return fail(409, 'organization_suspended');
      const apps = await appsOf(db, closing!);
      if (apps.length !== accepted.size || apps.some(app => !accepted.has(app.client_id))) return fail(409, 'apps_not_accepted');
      await db.query('INSERT INTO account_merge_apps(merge_id,client_id) SELECT $1,id FROM unnest($2::text[]) AS accepted(id)', [row.id, [...accepted]]);
      await db.query(`UPDATE account_merges SET status='waiting',closing_person_id=$2,confirmed_by=$3,confirmed_at=clock_timestamp(),wait_ends_at=clock_timestamp()+make_interval(days=>$4) WHERE id=$1`,
        [row.id, closing, personId, mergePolicy.objectDays]);
      await tell(db, row, 'waiting');
      return this.state(db, personId, actor);
    });
  }

  private async own(db: PoolClient, personId: string, id: string) {
    const row = await mergeRow(db, id);
    return row && (row.first_person_id === personId || row.second_person_id === personId) ? row : fail(404, 'account_merge_not_found');
  }

  /** Body `{ "mergeId" }`. Either account, at any moment before the merge. No recent sign-in is asked: stopping is always safe. */
  async stop(personId: string, actor: AuthenticatedSubject, input: unknown) {
    if (!only(input, ['mergeId']) || !validId(input.mergeId)) return fail(400, 'invalid_account_merge');
    return this.inTransaction(personId, actor, 'share', async db => {
      const row = await this.own(db, personId, input.mergeId as string);
      if (row.status === 'merged' || row.status === 'finished' || row.status === 'undone') return fail(409, 'account_merge_closed');
      if (row.status !== 'stopped') await stopMerge(db, row, 'account_stopped', personId);
      return this.state(db, personId, actor);
    });
  }

  /** Body `{ "mergeId" }`, from the account that stayed. */
  async undo(personId: string, actor: AuthenticatedSubject, input: unknown) {
    if (!only(input, ['mergeId']) || !validId(input.mergeId)) return fail(400, 'invalid_account_merge');
    if (!this.recent(actor)) return fail(403, 'recent_sign_in_required');
    const result = await transaction(this.mergePool, async db => {
      const seen = await mergeRow(db, input.mergeId as string, '');
      if (!seen || seen.closing_person_id === null || keptOf(seen) !== personId) return fail(404, 'account_merge_not_found');
      const left = await undoMerge(db, seen, personId);
      // Checked under the locks, and before the commit: an ended sign-in changes nothing.
      await this.person(db, personId, actor, 'update');
      return { ...await this.state(db, personId, actor), notReturned: left };
    });
    return result;
  }

  /**
   * The account that closed can still sign in, for one thing only: to see the
   * merge and undo it. Its own fresh sign-in is the proof.
   */
  async closedStatus(personId: string, actor: AuthenticatedSubject) {
    return transaction(this.mergePool, async db => {
      const row = await this.closed(db, personId, actor);
      return { contract: accountMergeContract, merge: { id: row.id, mergedAt: row.merged_at!.toISOString(), undoUntil: row.undo_until!.toISOString(),
        otherEmail: maskedEmail(row.first_person_id === personId ? row.second_email : row.first_email) } };
    });
  }
  async undoClosed(personId: string, actor: AuthenticatedSubject, input: unknown) {
    if (!only(input, ['mergeId']) || !validId(input.mergeId)) return fail(400, 'invalid_account_merge');
    if (!this.recent(actor)) return fail(403, 'recent_sign_in_required');
    return transaction(this.mergePool, async db => {
      const seen = await mergeRow(db, input.mergeId as string, '');
      if (seen?.closing_person_id !== personId) return fail(404, 'account_merge_not_found');
      const row = await lockForMove(db, seen);
      await this.closed(db, personId, actor);
      const left = await undoMerge(db, row, personId);
      return { contract: accountMergeContract, undone: true, notReturned: left };
    });
  }
  /** The same checks as any sign-in, except that the account is suspended, and only by an open merge. */
  private async closed(db: PoolClient, personId: string, actor: AuthenticatedSubject) {
    if (!actor.sid || actor.client !== 'accesslobby-web') return fail(401, 'account_session_unauthorized');
    try { await lockRequestAuthentication(db, personId, actor, { closedByMerge: true }); }
    catch (error) { if (error instanceof RequestAuthenticationError) return fail(error.status, error.code); throw error; }
    const row = await openMerge(db, personId);
    if (row?.status !== 'merged' || row.closing_person_id !== personId || row.undo_until!.getTime() <= Date.now()) return fail(403, 'identity_suspended');
    return row;
  }
}

/** True while this account is closed by a merge that can still be undone. */
export const closedByOpenMerge = async (pool: Pool, personId: string) => (await pool.query(`SELECT 1 FROM account_merges g JOIN persons p ON p.id=g.closing_person_id
  WHERE g.closing_person_id=$1 AND g.status='merged' AND g.undo_until>clock_timestamp() AND p.status='suspended' AND p.status_version=g.closed_status_version`, [personId])).rowCount !== 0;

/** The owners' side of each organization the closing account belongs to. */
export class OrganizationMergeStore {
  constructor(private readonly organizations: OrganizationStore) {}

  async list(actor: string, organizationId: string, auth?: AuthenticatedSubject) {
    return this.organizations.readWorkspace(actor, organizationId, false, auth, (db, role) => this.view(db, organizationId, role));
  }

  /** Only owners are told; anybody else gets an empty list, so a page may always ask. */
  private async view(db: PoolClient, organizationId: string, role: OrganizationRole) {
    const rows = role !== 'owner' ? [] : (await db.query<{ id: string; closing_person_id: string; kept: string; wait_ends_at: Date; role: OrganizationRole; kept_role: OrganizationRole | null;
      other_owner: boolean; agreed: OrganizationRole | null }>(`SELECT g.id,g.closing_person_id,k.id AS kept,g.wait_ends_at,m.role,s.role AS kept_role,r.role AS agreed,
        EXISTS(SELECT 1 FROM organization_memberships w JOIN persons p ON p.id=w.person_id AND p.status='active' WHERE w.organization_id=$1 AND w.role='owner' AND w.status='active'
          AND w.person_id<>g.closing_person_id AND w.person_id<>k.id) AS other_owner
      FROM account_merges g JOIN organization_memberships m ON m.organization_id=$1 AND m.person_id=g.closing_person_id AND m.status='active'
        CROSS JOIN LATERAL (SELECT CASE WHEN g.first_person_id=g.closing_person_id THEN g.second_person_id ELSE g.first_person_id END AS id) k
        LEFT JOIN organization_memberships s ON s.organization_id=$1 AND s.person_id=k.id AND s.status='active'
        LEFT JOIN account_merge_roles r ON r.merge_id=g.id AND r.organization_id=$1
      WHERE g.status='waiting' AND g.ended_at IS NULL ORDER BY g.wait_ends_at,g.id LIMIT 50`, [organizationId])).rows;
    return { contract: organizationMergesContract, organizationId: organizationId.toLowerCase(), merges: rows.map(row => {
      const higher = row.kept_role !== null && higherRole(row.role, row.kept_role);
      return { id: row.id, closingPersonId: row.closing_person_id, stayingPersonId: row.kept, endsAt: row.wait_ends_at.toISOString(), role: row.role, stayingRole: row.kept_role,
        higherRole: !higher ? null : row.role === 'owner' && !row.other_owner ? 'moves' as const : row.agreed && !higherRole(row.role, row.agreed) ? 'agreed' as const : 'needs_owner' as const };
    }) };
  }

  /** Body `{ "action": "stop" }` or `{ "action": "agree_role" }`. Nobody decides about their own accounts here. */
  async decide(actor: string, organizationId: string, mergeId: string, input: unknown, auth?: AuthenticatedSubject) {
    if (!validId(mergeId)) return fail(404, 'account_merge_not_found');
    if (!only(input, ['action']) || (input.action !== 'stop' && input.action !== 'agree_role')) return fail(400, 'invalid_account_merge');
    return this.organizations.manageWorkspace(actor, organizationId, auth, async (db, role, event) => {
      if (role !== 'owner') return fail(403, 'membership_permission_denied');
      const row = await mergeRow(db, mergeId), item = (await this.view(db, organizationId, role)).merges.find(merge => merge.id === mergeId.toLowerCase());
      if (!row || !item) return fail(404, 'account_merge_not_found');
      const me = actor.toLowerCase();
      if (me === row.first_person_id || me === row.second_person_id) return fail(403, 'own_account_merge');
      if (input.action === 'stop') {
        await stopMerge(db, row, 'owner_stopped', me);
        await event('account_merge.stopped');
      } else {
        if (item.higherRole === null || item.higherRole === 'moves') return fail(409, 'account_merge_role_not_needed');
        await db.query(`INSERT INTO account_merge_roles(merge_id,organization_id,role,confirmed_by) VALUES($1,$2,$3,$4)
          ON CONFLICT(merge_id,organization_id) DO UPDATE SET role=EXCLUDED.role,confirmed_by=EXCLUDED.confirmed_by,confirmed_at=clock_timestamp()`, [row.id, organizationId, item.role, me]);
        await event('account_merge.role_agreed');
      }
      return this.view(db, organizationId, role);
    });
  }
}

/** Runs on every API instance. Each step is its own transaction; a merge somebody is working on waits for the next pass. */
export class AccountMergeScheduler {
  constructor(private readonly pool: Pool) {}

  /** The proof ran out: nothing was agreed, so nobody is told. */
  private expireProofs() {
    return transaction(this.pool, async db => {
      const rows = (await db.query<MergeRow>(`SELECT ${columns} FROM account_merges g WHERE g.status IN ('proving','joined') AND g.proof_ends_at<=clock_timestamp() ORDER BY g.id LIMIT 100 FOR UPDATE SKIP LOCKED`)).rows;
      for (const row of rows) await stopMerge(db, row, 'proof_expired');
      return rows.length;
    });
  }

  /** The way back has passed. The old sign-in goes through the deletion steps an operator already follows (DAT-001). */
  private finish(id: string) {
    return transaction(this.pool, async db => {
      const seen = await mergeRow(db, id, '');
      await db.query('SELECT id FROM persons WHERE id=$1 FOR UPDATE', [seen!.closing_person_id]);
      const row = (await mergeRow(db, id))!;
      if (row.status !== 'merged' || row.undo_until!.getTime() > Date.now()) return false;
      await db.query(`INSERT INTO account_deletion_requests(id,person_id,status) SELECT $1,$2,'requested'
        WHERE NOT EXISTS(SELECT 1 FROM account_deletion_requests WHERE person_id=$2 AND status IN ('requested','completed'))`, [randomUUID(), row.closing_person_id]);
      await db.query("UPDATE account_merges SET status='finished',ended_at=clock_timestamp(),first_email=NULL,second_email=NULL WHERE id=$1", [id]);
      return true;
    });
  }

  async runOnce(): Promise<{ expired: number; merged: number; stopped: number; finished: number; failed: number }> {
    const result = { expired: await this.expireProofs(), merged: 0, stopped: 0, finished: 0, failed: 0 };
    const due = (await this.pool.query<{ id: string; status: string }>(`SELECT g.id,g.status FROM account_merges g WHERE g.status='waiting' AND (g.wait_ends_at<=clock_timestamp())
      OR g.status='merged' AND g.undo_until<=clock_timestamp() ORDER BY coalesce(g.undo_until,g.wait_ends_at),g.id LIMIT 50`)).rows;
    for (const { id, status } of due) {
      // One merge that cannot go on must not hold up the others.
      try {
        if (status === 'merged') { if (await this.finish(id)) result.finished += 1; continue; }
        const outcome = await transaction(this.pool, db => completeMerge(db, id));
        if (outcome !== 'skipped') result[outcome] += 1;
      } catch (error) {
        result.failed += 1;
        console.error(JSON.stringify({ event: 'account.merge_step_failed', merge: id, code: (error as { code?: string }).code ?? 'error' }));
      }
    }
    return result;
  }

  start(intervalMs = 5 * 60_000): void {
    const run = () => { this.runOnce().catch(() => { /* The next pass retries; nothing is half done. */ }); };
    setTimeout(run, 40_000).unref();
    setInterval(run, intervalMs).unref();
  }
}
